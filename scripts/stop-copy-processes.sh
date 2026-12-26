# Find and stop what a throwaway copy of Sage left running. `make screenshots`
# and `make smoke-local` source this file, so the code that picks processes to
# stop is written once. Sourcing it runs nothing.
#
# Ollama and Chat run in process groups of their own, so a copy that crashes or
# is killed can leave them holding its ports.

# Print the ids of the processes whose program sits inside the app at $1, one a
# line. $1 is the copy's absolute path, such as /path/to/Sage.app. It fails,
# and prints nothing, when $1 is not an absolute path to an .app folder.
copy_processes() {
  [ "$#" -eq 1 ] || return 1
  # The bundle as the script named it, and with symlinks resolved, since a
  # process may show either.
  copy_app="${1%/}/"
  [ -d "$copy_app" ] || return 1
  copy_app_real="$(cd "$copy_app" && pwd -P)/"
  for path in "$copy_app" "$copy_app_real"; do
    case $path in
      /?*/?*.app/) ;;
      *) return 1 ;;
    esac
  done
  # Only processes whose program sits inside the copy's bundle. The paths
  # must reach awk itself: an empty pattern would match every process.
  ps -x -U "$(id -u)" -o pid=,command= |
    COPY_APP="$copy_app" COPY_APP_REAL="$copy_app_real" SELF="$$" awk '
      BEGIN {
        app = ENVIRON["COPY_APP"]
        real = ENVIRON["COPY_APP_REAL"]
        if (length(app) < 12 || length(real) < 12) exit 0
      }
      {
        pid = $1
        command = $0
        sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "", command)
        if (pid == ENVIRON["SELF"]) next
        if (index(command, app) == 1 || index(command, real) == 1) print pid
      }'
}

# Stop the processes copy_processes finds for the app at $1.
stop_copy_processes() {
  pids=$(copy_processes "$@") || return 0
  [ -n "$pids" ] || return 0
  # The copy starts Sage, Ollama and its runners, and Chat. Far more than
  # that means the match is wrong, so stop nothing.
  count=$(echo "$pids" | wc -l | tr -d ' ')
  if [ "$count" -gt 10 ]; then
    echo "Found $count processes that look like the copy's, more than it starts. Not stopping any." >&2
    return 0
  fi
  echo "Stopping what the copy left running:" $pids >&2
  # shellcheck disable=SC2086
  kill $pids 2>/dev/null || true
  i=0
  left=$pids
  while [ "$i" -lt 50 ]; do
    still=""
    for pid in $left; do
      if kill -0 "$pid" 2>/dev/null; then
        still="$still $pid"
      fi
    done
    left=$still
    [ -n "$left" ] || return 0
    i=$((i + 1))
    sleep 0.1
  done
  # shellcheck disable=SC2086
  kill -KILL $left 2>/dev/null || true
}
