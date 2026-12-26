.PHONY: setup check check-native-sdk-version check-private-keywords test test-js test-zig test-frontend test-agent test-eval-dashboard test-scripts test-security fe-build build dev reset-dev seed-dev seed-local screenshots eval eval-upload eval-download eval-dashboard-build eval-dashboard-dev eval-dashboard-start package package-local smoke-local app-icon package-archive release-archive precommit

# `native build` / `native test` drive this repo's ejected build.zig.
# Pass the global CLI only when it is actually installed; otherwise
# build.zig reads NATIVE_SDK_PATH or asks `npm root -g` itself.
NATIVE_SDK_PATH ?= $(shell npm root -g 2>/dev/null)/@native-sdk/cli
NATIVE_SDK_FLAG := $(if $(wildcard $(NATIVE_SDK_PATH)/src/root.zig),-Dnative-sdk-path="$(NATIVE_SDK_PATH)",)

# ReleaseSafe protects integer operations in shipped/native build binaries.
# Override for local performance experiments with NATIVE_OPTIMIZE=ReleaseFast.
NATIVE_OPTIMIZE ?= ReleaseSafe

# Memory is a build-and-release option, not a user-facing setting. Enable it
# with `SAGE_MEMORY=true make dev|build|package-local`. `make package` refuses
# it: that app opens your real journal, and a release that follows a Memory
# build deletes every chat. The message sits in a variable because a comma in
# the text would split the arguments of `$(error)`. Make adds the final period.
SAGE_MEMORY ?= false
MEMORY_FLAG := -Dmemory=$(SAGE_MEMORY)
package_memory_error := make package builds the real Sage, which opens your journal. A Memory build on it, followed by a release, deletes every chat. Run SAGE_MEMORY=true make package-local instead

# The pinned Native SDK CLI. CI installs exactly this version, and the
# record lives in the repo so the build is reproducible.
NATIVE_SDK_VERSION := $(shell cat .native-sdk-version 2>/dev/null)

setup:
	npm --prefix frontend install
	npm --prefix agent install
	npm --prefix eval-dashboard install

# Fail before compiling if the global CLI is not the pinned version.
check-native-sdk-version:
	@installed="$$(native --version 2>/dev/null | cut -d' ' -f2)"; \
	if [ "$$installed" != "$(NATIVE_SDK_VERSION)" ]; then \
		echo "Native SDK CLI is $${installed:-missing}, expected $(NATIVE_SDK_VERSION). Install it with: npm install -g @native-sdk/cli@$(NATIVE_SDK_VERSION)"; \
		exit 1; \
	fi

# Fail when a keyword from the gitignored .private-keywords file shows up in a
# file, a path, or a commit no remote has yet. With no file, as in CI, it
# passes with a note. `make check` and `make test` both run it.
check-private-keywords:
	$(HOLD) sh scripts/private-keywords.sh

check: check-private-keywords check-native-sdk-version
	sh scripts/release-version.sh
	native check
	npm --prefix frontend run check
	npm --prefix frontend run typecheck
	npm --prefix agent run check
	npm --prefix agent run typecheck
	npm --prefix eval-dashboard run check
	npm --prefix eval-dashboard run typecheck

# `make test` runs every test group at once. scripts/held-output.sh holds each
# command's output and prints it in one piece when the command ends, because
# make 3.81 on macOS has no --output-sync. Run one group, such as
# `make test-zig`, to see its output as it comes.
TEST_JS_GROUPS := test-frontend test-agent test-eval-dashboard test-scripts test-security
HOLD_OUTPUT := HOLD="sh scripts/held-output.sh"

test:
	@$(MAKE) --no-print-directory -k -j $(HOLD_OUTPUT) test-zig $(TEST_JS_GROUPS) check-private-keywords

# Every group but the Zig tests. CI runs this on Linux.
test-js:
	@$(MAKE) --no-print-directory -k -j $(HOLD_OUTPUT) $(TEST_JS_GROUPS)

# The app tests run in several processes at once. Pass
# NATIVE_TEST_FLAGS=-Dtest-shards=1 for one process.
test-zig:
	$(HOLD) native test $(NATIVE_SDK_FLAG) $(MEMORY_FLAG) $(NATIVE_TEST_FLAGS)

test-frontend:
	$(HOLD) npm --prefix frontend run test

test-agent:
	$(HOLD) npm --prefix agent run test:evals
	$(HOLD) npm --prefix agent run test:scripts
	$(HOLD) npm --prefix agent run test:world

test-eval-dashboard:
	$(HOLD) npm --prefix eval-dashboard test

test-scripts:
	$(HOLD) sh scripts/release-version.test.sh
	$(HOLD) sh scripts/reset-dev.test.sh
	$(HOLD) sh scripts/held-output.test.sh
	$(HOLD) sh scripts/seed-local.test.sh
	$(HOLD) sh scripts/private-keywords.test.sh
	$(HOLD) sh scripts/sign-app.test.sh
	$(HOLD) sh scripts/check-profile.test.sh
	$(HOLD) sh scripts/unpack-app.test.sh
	$(HOLD) sh scripts/notarize.test.sh
	$(HOLD) sh scripts/smoke-local.test.sh

test-security:
	$(HOLD) node --test --experimental-strip-types security-tests/*.test.ts
	$(HOLD) sh security-tests/seed-dev-dev-only.sh
	$(HOLD) sh security-tests/screenshots-isolated.sh
	$(HOLD) sh security-tests/agent-dev-modules.sh
	$(HOLD) sh security-tests/package-local-isolated.sh
	$(HOLD) sh security-tests/smoke-local-isolated.sh

# Runs a sweep file from agent/evals/content/sweeps. SWEEP picks the file. CLOUD picks
# where the judge and the simulated user run (claude or gateway), and only when it is
# on the make command line: other tools export CLOUD too. ARGS adds runner options
# (--dry-run, --yes) and eve filters (--tag example).
eval:
	node --experimental-strip-types agent/scripts/eval/run.ts --sweep $(or $(SWEEP),default) $(if $(filter command line,$(origin CLOUD)),--cloud $(CLOUD)) $(ARGS)

eval-upload:
	sh scripts/eval-upload.sh

eval-download:
	sh scripts/eval-download.sh

eval-dashboard-build:
	npm --prefix eval-dashboard run build

eval-dashboard-dev:
	npm --prefix eval-dashboard run dev

eval-dashboard-start:
	npm --prefix eval-dashboard run start

fe-build:
	npm --prefix frontend run build

build: fe-build
	native build $(NATIVE_SDK_FLAG) $(MEMORY_FLAG) -Doptimize=$(NATIVE_OPTIMIZE)

# The dev app runs the pinned Ollama CLI from third_party/ollama/ on port 11436,
# and loads the speech library the build installs in zig-out/lib/.
dev:
	@ollama_bin="$$(sh scripts/fetch-ollama.sh)" || exit 1; \
	agent_pid=""; \
	if curl -sf -o /dev/null --max-time 1 http://127.0.0.1:2000/eve/v1/health; then \
		echo "Chat agent already running on port 2000"; \
	else \
		echo "Starting Chat agent on port 2000"; \
		npm --prefix agent install; \
		npm --prefix agent run dev & \
		agent_pid=$$!; \
		i=0; \
		while [ $$i -lt 50 ]; do \
			if curl -sf -o /dev/null --max-time 1 http://127.0.0.1:2000/eve/v1/health; then \
				break; \
			fi; \
			i=$$((i + 1)); \
			sleep 0.1; \
		done; \
	fi; \
	trap 'if [ -n "$$agent_pid" ]; then kill $$agent_pid 2>/dev/null; pkill -P $$agent_pid 2>/dev/null; fi' EXIT INT TERM; \
	SAGE_OLLAMA_PATH="$$ollama_bin" SAGE_SPEECH_LIB_PATH="$(CURDIR)/zig-out/lib/libSageSpeech.dylib" SAGE_DEV_EVE_WORKFLOW_DIR="$(CURDIR)/agent/.eve/.workflow-data" native dev $(NATIVE_SDK_FLAG) $(MEMORY_FLAG)

# Delete the dev app's data so the next `make dev` opens first-launch setup.
# Never touches the packaged app. YES=1 skips the prompt.
reset-dev:
	@YES="$(YES)" sh scripts/reset-dev.sh

# Reset the dev app, then fill its journal with the entries in SEED, dated up
# to this week. Dream does not run. Never touches the packaged app. YES=1 skips
# the reset prompt. CHATS=1 also runs Dream and holds the chats in SEED's
# chats.yaml with the real Chat agent on qwen3.5:9b, which takes 15 to 35 min.
SEED ?= $(CURDIR)/scripts/seed
seed-dev:
	@ollama_bin="$$(sh scripts/fetch-ollama.sh)" || exit 1; \
	YES="$(YES)" SEED="$(SEED)" CHATS="$(CHATS)" SAGE_MEMORY="$(SAGE_MEMORY)" SAGE_OLLAMA_PATH="$$ollama_bin" sh scripts/seed-dev.sh

# Replace Sage Local's journal with a copy of the dev journal that make
# seed-dev wrote. Never touches the installed Sage's data. YES=1 skips the
# prompt.
seed-local:
	@YES="$(YES)" sh scripts/seed-local.sh

# Build a throwaway packaged Sage with automation on, start it on a copy of the
# dev journal (run make seed-dev CHATS=1 first), and capture each screen, entry,
# and chat in light and dark into zig-out/screenshots, or OUT. Never opens your
# own journal. Needs Screen Recording access for the terminal.
screenshots:
	@OUT="$(OUT)" NATIVE_OPTIMIZE="$(NATIVE_OPTIMIZE)" sh scripts/screenshots.sh

# The real app, which opens your journal and its Keychain item. Try a change
# with `make package-local` instead.
package:
	$(if $(filter-out false,$(SAGE_MEMORY)),$(error $(package_memory_error)))
	npm --prefix frontend run build
	npm --prefix agent install --omit=dev
	npm --prefix agent run build
	native build $(NATIVE_SDK_FLAG) $(MEMORY_FLAG) -Doptimize=$(NATIVE_OPTIMIZE)
	native package --target macos --binary zig-out/bin/Sage
	sh scripts/copy-agent-into-app.sh zig-out/package/Sage.app zig-out/lib/libSageSpeech.dylib
	@echo "zig-out/package/Sage.app opens your real journal. Use make package-local to try changes."

# Sage Local: the same app with its own id, journal, Keychain item, web
# storage, and ports (Ollama 11437, Chat 2002), and no update feed. It runs
# beside the installed Sage and make dev. Everything lands in zig-out/local, so
# zig-out/bin and zig-out/package stay as they are. The Info.plist edits come
# before copy-agent-into-app.sh, which signs the app.
package-local:
	npm --prefix frontend run build
	npm --prefix agent install --omit=dev
	npm --prefix agent run build
	native build $(NATIVE_SDK_FLAG) $(MEMORY_FLAG) -Dlocal=true -Dinstall-prefix="$(CURDIR)/zig-out/local" -Doptimize=$(NATIVE_OPTIMIZE)
	native package --target macos --binary zig-out/local/bin/Sage --output "zig-out/local/Sage Local.app"
	/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.wasimxyz.sage-local" "zig-out/local/Sage Local.app/Contents/Info.plist"
	/usr/libexec/PlistBuddy -c "Set :CFBundleName Sage Local" "zig-out/local/Sage Local.app/Contents/Info.plist"
	/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Sage Local" "zig-out/local/Sage Local.app/Contents/Info.plist"
	sh scripts/copy-agent-into-app.sh "zig-out/local/Sage Local.app" zig-out/local/lib/libSageSpeech.dylib

# Build Sage Local, then launch a copy of it on scratch journals and check that
# the packaged app works: the page, the journal, local AI, Chat, the lock, a
# relaunch, a force quit, and a clean quit. Never opens a journal of yours, and
# never downloads a model. CHAT=1 also sends one Chat message, and DREAM=1 also
# runs Dream on one entry. Quit Sage Local first, since the copy uses its ports.
smoke-local:
	@sh scripts/smoke-local.sh --before-build
	@$(MAKE) --no-print-directory package-local
	@CHAT="$(CHAT)" DREAM="$(DREAM)" SAGE_MEMORY="$(SAGE_MEMORY)" NATIVE_OPTIMIZE="$(NATIVE_OPTIMIZE)" sh scripts/smoke-local.sh

# Render the app icon files in assets/ from scripts/app-icon.html. Needs Google
# Chrome and Xcode 26 or later. Commit what it writes.
app-icon:
	sh scripts/render-app-icon.sh

package-archive: package
	$(MAKE) release-archive

# Sign zig-out/package/Sage.app again, notarize it, and build the DMG and the
# update ZIP. With SAGE_SIGN_IDENTITY set, the app is signed with that
# Developer ID, the app and then the DMG go to Apple's notary service, and the
# ZIP is made last from the stapled app. Without it, the app stays ad hoc and
# the notarize and check steps skip. The release workflow runs package and this
# in separate jobs, so the signing key is only on a runner that installs no npm
# package.
release-archive:
	sh scripts/sign-app.sh zig-out/package/Sage.app
	sh scripts/notarize.sh zig-out/package/Sage.app
	sh scripts/archive-packaged-app.sh
	sh scripts/update-archive-packaged-app.sh
	sh scripts/check-signed-app.sh

precommit:
	make check
	make test
	make package-local
