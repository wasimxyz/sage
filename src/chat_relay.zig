//! Carries the Chat screen's requests to packaged Chat.
//!
//! The web view must not call Chat's port itself. When Chat hangs and then
//! dies, WebKit sends a waiting request again to whatever listens on the port
//! next, with the message in it, and nothing on the page can stop that. So the
//! page hands each request to Sage with `chat.request`. Sage connects through
//! `eve_sidecar.connectToServer`, which checks that its own Chat server holds
//! the port, and it never sends a request twice. A connection that is already
//! open cannot move to another program.
//!
//! Sage adds the token here, so a packaged page never holds it.
//!
//! Each request has its own worker thread. The worker leaves what it reads in
//! the request, and `drain` hands it to the page on the loop thread as window
//! events: one `chat:response`, any number of `chat:data`, and one `chat:end`.

const std = @import("std");
const native_sdk = @import("native_sdk");
const agent_server = @import("agent_server.zig");
const eve_sidecar = @import("eve_sidecar.zig");
const journal = @import("journal.zig");

/// The page keeps a stream open for each chat it follows, next to its sends
/// and health checks.
pub const max_active: usize = 16;
const max_id_len: usize = 40;
const max_path_len: usize = 512;
const max_header_value_len: usize = 256;
const max_response_head: usize = 16 * 1024;
/// A worker waits once this much is unread, so a stuck page cannot fill memory.
const max_pending: usize = 1024 * 1024;
const pending_wait_ms: i64 = 5;
/// The reply bytes in one `chat:data` event. In base64, with the id, that stays
/// under the 8 KiB the Native SDK sets for an event. A multiple of 3, so only
/// the last one is padded.
const event_bytes: usize = 6000;
const path_prefix = "/eve/v1/";

/// The only headers the page may set. Sage writes `Host`, `Authorization`,
/// `Connection`, and `Content-Length` itself.
const page_headers = [_][]const u8{
    "accept",
    "content-type",
    "x-sage-chat-id",
    "x-sage-context-length",
    "x-sage-model",
    "x-sage-think",
};

/// Where the events go: the page, or a test.
pub const Emitter = struct {
    context: *anyopaque,
    emit_fn: *const fn (*anyopaque, name: []const u8, payload: []const u8) void,

    fn emit(self: Emitter, name: []const u8, payload: []const u8) void {
        self.emit_fn(self.context, name, payload);
    }
};

pub const Wake = struct {
    context: *anyopaque,
    wake_fn: *const fn (*anyopaque) void,
};

const Request = struct {
    relay: *Relay,
    id_buf: [max_id_len]u8 = undefined,
    id_len: usize = 0,
    /// The whole HTTP request, with the token. Zeroed when it is freed.
    bytes: []u8,
    /// The Chat server that may get it, from `Sidecar.listenerPid`.
    pid: i32,
    port: u16,
    abort: eve_sidecar.CancelAbort,
    thread: ?std.Thread = null,

    // `Relay.mutex` guards the rest.
    /// The `chat:response` payload, until `drain` sends it.
    response: ?[]u8 = null,
    pending: std.ArrayList(u8) = .empty,
    cancelled: bool = false,
    outcome: enum { running, complete, failed } = .running,

    fn id(self: *const Request) []const u8 {
        return self.id_buf[0..self.id_len];
    }

    fn destroy(self: *Request) void {
        const allocator = std.heap.page_allocator;
        std.crypto.secureZero(u8, self.bytes);
        allocator.free(self.bytes);
        if (self.response) |response| allocator.free(response);
        self.pending.deinit(allocator);
        allocator.destroy(self);
    }
};

pub const Relay = struct {
    io: std.Io = undefined,
    wake: ?Wake = null,
    mutex: std.Io.Mutex = .init,
    /// Only the loop thread adds, removes, or walks these.
    requests: std.ArrayList(*Request) = .empty,
    /// True from a worker's wake until the next `drain`, so a fast reply wakes
    /// the loop once per pass.
    woken: std.atomic.Value(bool) = .init(false),

    /// Start sending one request from the page. `payload` is
    /// `{ id, method, path, headers, body }`.
    pub fn start(
        self: *Relay,
        payload: []const u8,
        token: *const [agent_server.token_hex_len]u8,
        pid: i32,
        port: u16,
    ) !void {
        const allocator = std.heap.page_allocator;
        if (self.requests.items.len >= max_active) return error.TooManyChatRequests;

        const parsed = std.json.parseFromSlice(PageRequest, allocator, payload, .{}) catch
            return error.InvalidRequest;
        defer parsed.deinit();
        const page = parsed.value;
        if (!validId(page.id) or self.find(page.id) != null) return error.InvalidRequest;

        const bytes = try requestBytes(allocator, page, token, port);
        const request = allocator.create(Request) catch |err| {
            std.crypto.secureZero(u8, bytes);
            allocator.free(bytes);
            return err;
        };
        request.* = .{
            .relay = self,
            .bytes = bytes,
            .pid = pid,
            .port = port,
            .abort = .{ .io = self.io },
        };
        @memcpy(request.id_buf[0..page.id.len], page.id);
        request.id_len = page.id.len;
        errdefer request.destroy();

        try self.requests.ensureUnusedCapacity(allocator, 1);
        request.thread = try std.Thread.spawn(.{}, run, .{request});
        self.requests.appendAssumeCapacity(request);
    }

    /// Stop one request. The page gets its `chat:end` once the worker is done.
    pub fn cancel(self: *Relay, id: []const u8) void {
        if (self.find(id)) |request| self.cancelRequest(request);
    }

    /// Stop every request, when Sage locks or a new page starts. Text that has
    /// not reached the page is dropped.
    pub fn cancelAll(self: *Relay) void {
        for (self.requests.items) |request| self.cancelRequest(request);
    }

    /// Stop every request and wait for the workers, when Sage quits.
    pub fn stop(self: *Relay) void {
        self.cancelAll();
        for (self.requests.items) |request| {
            if (request.thread) |thread| thread.join();
            request.destroy();
        }
        self.requests.clearAndFree(std.heap.page_allocator);
    }

    /// Send the page what the workers have read. Runs on the loop thread.
    pub fn drain(self: *Relay, emitter: Emitter) void {
        const allocator = std.heap.page_allocator;
        self.woken.store(false, .release);
        var index: usize = 0;
        while (index < self.requests.items.len) {
            const request = self.requests.items[index];

            self.mutex.lockUncancelable(self.io);
            const response = request.response;
            request.response = null;
            var data = request.pending;
            request.pending = .empty;
            const outcome = request.outcome;
            const cancelled = request.cancelled;
            self.mutex.unlock(self.io);

            defer data.deinit(allocator);
            if (response) |payload| {
                defer allocator.free(payload);
                emitter.emit("chat:response", payload);
            }
            var failed = cancelled or outcome == .failed;
            emitData(allocator, emitter, request.id(), data.items) catch {
                // The page cannot use a reply with a hole in it.
                failed = true;
                if (outcome == .running) self.cancelRequest(request);
            };
            if (outcome == .running) {
                index += 1;
                continue;
            }

            var end_buf: [max_id_len + 32]u8 = undefined;
            const end = std.fmt.bufPrint(&end_buf, "{{\"id\":\"{s}\",\"ok\":{}}}", .{ request.id(), !failed }) catch unreachable;
            emitter.emit("chat:end", end);
            if (request.thread) |thread| thread.join();
            _ = self.requests.orderedRemove(index);
            request.destroy();
        }
    }

    fn find(self: *Relay, id: []const u8) ?*Request {
        for (self.requests.items) |request| {
            if (std.mem.eql(u8, request.id(), id)) return request;
        }
        return null;
    }

    fn cancelRequest(self: *Relay, request: *Request) void {
        const allocator = std.heap.page_allocator;
        self.mutex.lockUncancelable(self.io);
        request.cancelled = true;
        if (request.response) |response| allocator.free(response);
        request.response = null;
        request.pending.clearAndFree(allocator);
        self.mutex.unlock(self.io);
        request.abort.fire();
    }

    fn wakeLoop(self: *Relay) void {
        if (self.woken.swap(true, .acq_rel)) return;
        const wake = self.wake orelse return;
        wake.wake_fn(wake.context);
    }
};

const PageRequest = struct {
    id: []const u8,
    method: []const u8,
    path: []const u8,
    headers: std.json.ArrayHashMap([]const u8) = .{},
    body: ?[]const u8 = null,
};

fn validId(id: []const u8) bool {
    if (id.len == 0 or id.len > max_id_len) return false;
    for (id) |byte| if (!std.ascii.isAlphanumeric(byte) and byte != '-') return false;
    return true;
}

/// An eve route. The page can name no other path, and no spelling of one that
/// the server would decode or resolve into something else.
fn validPath(path: []const u8) bool {
    if (path.len > max_path_len or !std.mem.startsWith(u8, path, path_prefix)) return false;
    if (std.mem.indexOf(u8, path, "..") != null or std.mem.indexOf(u8, path, "//") != null) return false;
    for (path) |byte| switch (byte) {
        'a'...'z', 'A'...'Z', '0'...'9', '/', '-', '_', '.', '?', '=', '&' => {},
        else => return false,
    };
    return true;
}

fn allowedHeader(name: []const u8) bool {
    for (page_headers) |allowed| if (std.ascii.eqlIgnoreCase(allowed, name)) return true;
    return false;
}

fn validHeaderValue(value: []const u8) bool {
    if (value.len > max_header_value_len) return false;
    for (value) |byte| if (byte < 0x20 or byte > 0x7e) return false;
    return true;
}

/// The HTTP request for one page request. The page's text never reaches the
/// request line or a header unchecked, so it cannot add a header or a second
/// request.
fn requestBytes(
    allocator: std.mem.Allocator,
    page: PageRequest,
    token: *const [agent_server.token_hex_len]u8,
    port: u16,
) ![]u8 {
    const post = std.mem.eql(u8, page.method, "POST");
    if (!post and !std.mem.eql(u8, page.method, "GET")) return error.InvalidRequest;
    if (!post and page.body != null) return error.InvalidRequest;
    if (!validPath(page.path)) return error.InvalidRequest;

    var head_buf: [4096]u8 = undefined;
    defer std.crypto.secureZero(u8, &head_buf);
    var head = std.Io.Writer.fixed(&head_buf);
    writeHead(&head, page, token, port) catch |err| switch (err) {
        error.WriteFailed => return error.InvalidRequest,
        error.InvalidRequest => return error.InvalidRequest,
    };

    const body = page.body orelse "";
    const bytes = try allocator.alloc(u8, head.end + body.len);
    @memcpy(bytes[0..head.end], head.buffered());
    @memcpy(bytes[head.end..], body);
    return bytes;
}

fn writeHead(
    head: *std.Io.Writer,
    page: PageRequest,
    token: *const [agent_server.token_hex_len]u8,
    port: u16,
) error{ WriteFailed, InvalidRequest }!void {
    try head.print(
        "{s} {s} HTTP/1.1\r\nHost: {s}:{d}\r\nAuthorization: Bearer {s}\r\nConnection: close\r\n",
        .{ page.method, page.path, eve_sidecar.host, port, token },
    );
    if (std.mem.eql(u8, page.method, "POST")) {
        const body_len = if (page.body) |body| body.len else 0;
        try head.print("Content-Length: {d}\r\n", .{body_len});
    }
    var headers = page.headers.map.iterator();
    while (headers.next()) |header| {
        const name = header.key_ptr.*;
        const value = header.value_ptr.*;
        if (!allowedHeader(name) or !validHeaderValue(value)) return error.InvalidRequest;
        try head.print("{s}: {s}\r\n", .{ name, value });
    }
    try head.writeAll("\r\n");
}

fn run(request: *Request) void {
    const relay = request.relay;
    const complete = if (exchange(request)) |_| true else |_| false;
    relay.mutex.lockUncancelable(relay.io);
    request.outcome = if (complete) .complete else .failed;
    relay.mutex.unlock(relay.io);
    relay.wakeLoop();
}

/// Send the request once and read the answer to its end.
fn exchange(request: *Request) !void {
    const io = request.relay.io;
    const stream = eve_sidecar.connectToServer(io, request.pid, request.port) orelse return error.ChatNotListening;
    defer stream.close(io);
    request.abort.arm(stream);
    defer request.abort.disarm();

    var write_buf: [4096]u8 = undefined;
    defer std.crypto.secureZero(u8, &write_buf);
    var writer = stream.writer(io, &write_buf);
    try writer.interface.writeAll(request.bytes);
    try writer.interface.flush();

    var read_buf: [max_response_head]u8 = undefined;
    var reader = stream.reader(io, &read_buf);
    var http: std.http.Reader = .{
        .in = &reader.interface,
        .interface = undefined,
        .state = .ready,
        .max_head_len = max_response_head,
    };
    const head = try std.http.Client.Response.Head.parse(try http.receiveHead());
    try publishResponse(request, head);

    var body_buf: [16 * 1024]u8 = undefined;
    const body = http.bodyReader(&body_buf, head.transfer_encoding, head.content_length);
    while (true) {
        const part = body.peekGreedy(1) catch |err| switch (err) {
            error.EndOfStream => break,
            error.ReadFailed => return error.ReadFailed,
        };
        try publishData(request, part);
        body.toss(part.len);
    }
    // A closed connection also ends a body whose length was given.
    switch (http.state) {
        .ready, .body_none => {},
        else => return error.ChatReplyCutOff,
    }
}

fn publishResponse(request: *Request, head: std.http.Client.Response.Head) !void {
    const relay = request.relay;
    const allocator = std.heap.page_allocator;
    var out = std.Io.Writer.Allocating.init(allocator);
    errdefer out.deinit();
    const writer = &out.writer;
    try writer.print("{{\"id\":\"{s}\",\"status\":{d},\"headers\":[", .{ request.id(), @intFromEnum(head.status) });
    var headers = head.iterateHeaders();
    var first = true;
    while (headers.next()) |header| {
        if (!validHeaderValue(header.value) or !validHeaderValue(header.name)) continue;
        if (!first) try writer.writeByte(',');
        first = false;
        try writer.writeByte('[');
        try journal.writeJsonStringStreaming(writer, header.name);
        try writer.writeByte(',');
        try journal.writeJsonStringStreaming(writer, header.value);
        try writer.writeByte(']');
    }
    try writer.writeAll("]}");
    const payload = try out.toOwnedSlice();

    relay.mutex.lockUncancelable(relay.io);
    if (request.cancelled) {
        relay.mutex.unlock(relay.io);
        allocator.free(payload);
        return error.Cancelled;
    }
    request.response = payload;
    relay.mutex.unlock(relay.io);
    relay.wakeLoop();
}

fn publishData(request: *Request, part: []const u8) !void {
    const relay = request.relay;
    while (true) {
        relay.mutex.lockUncancelable(relay.io);
        if (request.cancelled) {
            relay.mutex.unlock(relay.io);
            return error.Cancelled;
        }
        if (request.pending.items.len < max_pending) {
            defer relay.mutex.unlock(relay.io);
            try request.pending.appendSlice(std.heap.page_allocator, part);
            break;
        }
        relay.mutex.unlock(relay.io);
        std.Io.sleep(relay.io, .fromMilliseconds(pending_wait_ms), .awake) catch {};
    }
    relay.wakeLoop();
}

/// Base64, because a read can end in the middle of a character.
fn emitData(allocator: std.mem.Allocator, emitter: Emitter, id: []const u8, data: []const u8) !void {
    if (data.len == 0) return;
    const encoder = std.base64.standard.Encoder;
    const prefix_len = max_id_len + 32;
    const buffer = try allocator.alloc(u8, prefix_len + encoder.calcSize(@min(data.len, event_bytes)) + 2);
    defer allocator.free(buffer);
    var rest = data;
    while (rest.len > 0) {
        const part = rest[0..@min(rest.len, event_bytes)];
        rest = rest[part.len..];
        const prefix = try std.fmt.bufPrint(buffer, "{{\"id\":\"{s}\",\"data\":\"", .{id});
        const encoded = encoder.encode(buffer[prefix.len..], part);
        const end = prefix.len + encoded.len;
        @memcpy(buffer[end..][0..2], "\"}");
        emitter.emit("chat:data", buffer[0 .. end + 2]);
    }
}

const test_token: [agent_server.token_hex_len]u8 = @splat('a');

/// Collects the events as the page would.
const TestPage = struct {
    response: std.ArrayList(u8) = .empty,
    body: std.ArrayList(u8) = .empty,
    events: usize = 0,
    ended: ?bool = null,

    fn emitter(self: *TestPage) Emitter {
        return .{ .context = self, .emit_fn = take };
    }

    fn take(context: *anyopaque, name: []const u8, payload: []const u8) void {
        const self: *TestPage = @ptrCast(@alignCast(context));
        self.taken(name, payload) catch @panic("a test event could not be read");
    }

    fn taken(self: *TestPage, name: []const u8, payload: []const u8) !void {
        const allocator = std.testing.allocator;
        std.debug.assert(self.ended == null);
        try std.testing.expect(payload.len <= native_sdk.platform.max_window_event_detail_bytes);
        const parsed = try std.json.parseFromSlice(std.json.Value, allocator, payload, .{});
        defer parsed.deinit();
        const fields = parsed.value.object;
        try std.testing.expectEqualStrings("r-1", fields.get("id").?.string);
        if (std.mem.eql(u8, name, "chat:response")) {
            try self.response.appendSlice(allocator, payload);
        } else if (std.mem.eql(u8, name, "chat:data")) {
            const encoded = fields.get("data").?.string;
            const decoder = std.base64.standard.Decoder;
            const into = try self.body.addManyAsSlice(allocator, try decoder.calcSizeForSlice(encoded));
            try decoder.decode(into, encoded);
            self.events += 1;
        } else {
            self.ended = fields.get("ok").?.bool;
        }
    }

    fn drainUntilEnd(self: *TestPage, relay: *Relay) !void {
        var waited: usize = 0;
        while (self.ended == null) : (waited += 1) {
            if (waited > 1000) return error.TestTimedOut;
            relay.drain(self.emitter());
            try std.Io.sleep(relay.io, .fromMilliseconds(5), .awake);
        }
    }

    fn deinit(self: *TestPage) void {
        self.response.deinit(std.testing.allocator);
        self.body.deinit(std.testing.allocator);
    }
};

/// Stands in for Chat on a port of its own: takes one connection, reads the
/// request, and answers with `parts`, one write each.
const TestServer = struct {
    listener: std.Io.net.Server,
    parts: []const []const u8,
    /// Wait for the other side to hang up before closing.
    hold: bool = false,
    request: [4096]u8 = undefined,
    request_len: usize = 0,
    thread: ?std.Thread = null,

    fn listen(self: *TestServer, parts: []const []const u8, hold: bool) !u16 {
        const bind = try std.Io.net.IpAddress.parseIp4(eve_sidecar.host, 0);
        self.* = .{ .listener = try std.Io.net.IpAddress.listen(&bind, std.testing.io, .{}), .parts = parts, .hold = hold };
        self.thread = try std.Thread.spawn(.{}, serve, .{self});
        return self.listener.socket.address.getPort();
    }

    fn serve(self: *TestServer) void {
        const io = std.testing.io;
        const stream = self.listener.accept(io) catch return;
        defer stream.close(io);
        var read_buf: [4096]u8 = undefined;
        var reader = stream.reader(io, &read_buf);
        while (std.mem.indexOf(u8, self.request[0..self.request_len], "made-up text\"}") == null) {
            const part = reader.interface.peekGreedy(1) catch return;
            @memcpy(self.request[self.request_len..][0..part.len], part);
            self.request_len += part.len;
            reader.interface.toss(part.len);
        }
        var write_buf: [256]u8 = undefined;
        var writer = stream.writer(io, &write_buf);
        for (self.parts) |part| {
            writer.interface.writeAll(part) catch return;
            writer.interface.flush() catch return;
            std.Io.sleep(io, .fromMilliseconds(20), .awake) catch return;
        }
        if (self.hold) _ = reader.interface.peekGreedy(1) catch {};
    }

    fn close(self: *TestServer) void {
        if (self.thread) |thread| thread.join();
        self.listener.deinit(std.testing.io);
    }
};

const test_payload =
    \\{"id":"r-1","method":"POST","path":"/eve/v1/session/wrun_1?startIndex=2","headers":{"content-type":"application/json","x-sage-think":"1"},"body":"{\"message\":\"made-up text\"}"}
;

fn ownPid() i32 {
    return @intCast(std.c.getpid());
}

test "a request reaches Sage's own Chat server once, with the token, and its reply streams back" {
    var server: TestServer = undefined;
    // The leaf is cut in half between two chunks.
    const port = try server.listen(&.{
        "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nx-eve-stream-version: 27\r\nTransfer-Encoding: chunked\r\n\r\n",
        "8\r\n{\"a\":\"\xf0\x9f\r\n",
        "4\r\n\x8c\xbf\"}\r\n",
        "0\r\n\r\n",
    }, false);
    var relay: Relay = .{ .io = std.testing.io };
    defer relay.stop();
    var page: TestPage = .{};
    defer page.deinit();

    try relay.start(test_payload, &test_token, ownPid(), port);
    try page.drainUntilEnd(&relay);
    server.close();

    try std.testing.expectEqual(true, page.ended.?);
    try std.testing.expectEqualStrings(
        "POST /eve/v1/session/wrun_1?startIndex=2 HTTP/1.1\r\nHost: 127.0.0.1:",
        server.request[0..("POST /eve/v1/session/wrun_1?startIndex=2 HTTP/1.1\r\nHost: 127.0.0.1:").len],
    );
    const sent = server.request[0..server.request_len];
    try std.testing.expect(std.mem.indexOf(u8, sent, "\r\nAuthorization: Bearer " ++ test_token ++ "\r\n") != null);
    try std.testing.expect(std.mem.indexOf(u8, sent, "\r\nContent-Length: 26\r\n") != null);
    try std.testing.expect(std.mem.indexOf(u8, sent, "\r\nx-sage-think: 1\r\n") != null);
    try std.testing.expect(std.mem.endsWith(u8, sent, "\r\n\r\n{\"message\":\"made-up text\"}"));
    try std.testing.expect(std.mem.indexOf(u8, page.response.items, "\"status\":200") != null);
    try std.testing.expect(std.mem.indexOf(u8, page.response.items, "[\"x-eve-stream-version\",\"27\"]") != null);
    try std.testing.expectEqualStrings("{\"a\":\"\xf0\x9f\x8c\xbf\"}", page.body.items);
    try std.testing.expect(page.events >= 2);
    try std.testing.expectEqual(@as(usize, 0), relay.requests.items.len);
}

test "a long reply arrives whole, in events the Native SDK allows" {
    const body = "0123456789" ** 10_000;
    const head = std.fmt.comptimePrint("HTTP/1.1 200 OK\r\nContent-Length: {d}\r\n\r\n", .{body.len});
    var server: TestServer = undefined;
    const port = try server.listen(&.{ head, body }, false);
    var relay: Relay = .{ .io = std.testing.io };
    defer relay.stop();
    var page: TestPage = .{};
    defer page.deinit();
    try relay.start(test_payload, &test_token, ownPid(), port);
    try page.drainUntilEnd(&relay);
    server.close();

    try std.testing.expectEqual(true, page.ended.?);
    try std.testing.expectEqualStrings(body, page.body.items);
    try std.testing.expect(page.events >= body.len / event_bytes);
}

test "nothing is sent when another program holds the port" {
    const io = std.testing.io;
    const bind = try std.Io.net.IpAddress.parseIp4(eve_sidecar.host, 0);
    var listener = try std.Io.net.IpAddress.listen(&bind, io, .{});
    defer listener.deinit(io);
    var relay: Relay = .{ .io = io };
    defer relay.stop();
    var page: TestPage = .{};
    defer page.deinit();

    // The server Sage started has another process id than this port's owner.
    const parent: i32 = @intCast(std.c.getppid());
    try relay.start(test_payload, &test_token, parent, listener.socket.address.getPort());
    try page.drainUntilEnd(&relay);

    try std.testing.expectEqual(false, page.ended.?);
    try std.testing.expectEqual(@as(usize, 0), page.response.items.len);
    var waiting = [_]std.posix.pollfd{.{ .fd = listener.socket.handle, .events = std.posix.POLL.IN, .revents = 0 }};
    try std.testing.expectEqual(@as(c_int, 0), std.posix.system.poll(&waiting, 1, 100));
}

test "a reply that is cut off ends as failed, and the request is not sent again" {
    for ([_][]const u8{
        "HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\npartial",
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7\r\npartial\r\n",
        "HTTP/1.1 200",
        "",
    }) |answer| {
        var server: TestServer = undefined;
        const port = try server.listen(&.{answer}, false);
        var relay: Relay = .{ .io = std.testing.io };
        defer relay.stop();
        var page: TestPage = .{};
        defer page.deinit();
        try relay.start(test_payload, &test_token, ownPid(), port);
        try page.drainUntilEnd(&relay);
        try std.testing.expectEqual(false, page.ended.?);
        // The listener is still open, and nothing knocked again.
        var waiting = [_]std.posix.pollfd{.{ .fd = server.listener.socket.handle, .events = std.posix.POLL.IN, .revents = 0 }};
        try std.testing.expectEqual(@as(c_int, 0), std.posix.system.poll(&waiting, 1, 50));
        server.close();
    }
}

test "a cancelled request ends as failed and drops what the page has not read" {
    var server: TestServer = undefined;
    const port = try server.listen(&.{"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n7\r\npartial\r\n"}, true);
    var relay: Relay = .{ .io = std.testing.io };
    defer relay.stop();
    var page: TestPage = .{};
    defer page.deinit();
    try relay.start(test_payload, &test_token, ownPid(), port);

    // Wait until the text is there, without handing it to the page.
    var waited: usize = 0;
    while (true) : (waited += 1) {
        if (waited > 1000) return error.TestTimedOut;
        relay.mutex.lockUncancelable(relay.io);
        const unread = relay.requests.items[0].pending.items.len;
        relay.mutex.unlock(relay.io);
        if (unread > 0) break;
        try std.Io.sleep(relay.io, .fromMilliseconds(5), .awake);
    }
    relay.cancel("another");
    try std.testing.expect(!relay.requests.items[0].cancelled);
    relay.cancelAll();
    try page.drainUntilEnd(&relay);
    server.close();

    try std.testing.expectEqual(false, page.ended.?);
    try std.testing.expectEqual(@as(usize, 0), page.response.items.len);
    try std.testing.expectEqual(@as(usize, 0), page.body.items.len);
}

test "stop waits for a request that is still open" {
    var server: TestServer = undefined;
    const port = try server.listen(&.{"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"}, true);
    var relay: Relay = .{ .io = std.testing.io };
    try relay.start(test_payload, &test_token, ownPid(), port);
    relay.stop();
    try std.testing.expectEqual(@as(usize, 0), relay.requests.items.len);
    // The worker may have stopped before it connected.
    if (std.Io.net.IpAddress.connect(&server.listener.socket.address, std.testing.io, .{ .mode = .stream, .protocol = .tcp })) |stream| {
        stream.close(std.testing.io);
    } else |_| {}
    server.close();
}

// `frontend/src/lib/chat/chat-relay.ts` keeps a copy, `bridgeCallBytes`. The SDK
// drops the id of a call that is larger, so the page must not send one.
test "the page's limit for one bridge call is the Native SDK's" {
    const page = try std.Io.Dir.cwd().readFileAlloc(std.testing.io, "frontend/src/lib/chat/chat-relay.ts", std.testing.allocator, .limited(64 * 1024));
    defer std.testing.allocator.free(page);
    try std.testing.expect(std.mem.indexOf(u8, page, "const bridgeCallBytes = 1024 * 1024;") != null);
    try std.testing.expectEqual(@as(usize, 1024 * 1024), native_sdk.bridge.max_message_bytes);
}

test "the page cannot reach another route, add a header, or set the token" {
    var relay: Relay = .{ .io = std.testing.io };
    defer relay.stop();
    for ([_][]const u8{
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/.well-known/workflow/v1/flow\"}",
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/../../.well-known/workflow/v1/flow\"}",
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/%2e%2e/x\"}",
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/health HTTP/1.1\\r\\nX: y\"}",
        "{\"id\":\"r-1\",\"method\":\"DELETE\",\"path\":\"/eve/v1/health\"}",
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/health\",\"body\":\"x\"}",
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/health\",\"headers\":{\"authorization\":\"Bearer x\"}}",
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/health\",\"headers\":{\"host\":\"x\"}}",
        "{\"id\":\"r-1\",\"method\":\"GET\",\"path\":\"/eve/v1/health\",\"headers\":{\"x-sage-model\":\"a\\r\\nX: y\"}}",
        "{\"id\":\"r\\\"1\",\"method\":\"GET\",\"path\":\"/eve/v1/health\"}",
        "{\"id\":\"\",\"method\":\"GET\",\"path\":\"/eve/v1/health\"}",
        "{\"method\":\"GET\",\"path\":\"/eve/v1/health\"}",
        "not json",
    }) |payload| {
        try std.testing.expectError(error.InvalidRequest, relay.start(payload, &test_token, ownPid(), 1));
    }
    try std.testing.expectEqual(@as(usize, 0), relay.requests.items.len);
}
