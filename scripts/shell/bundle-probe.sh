#!/bin/zsh
# Whether Cadrega 3 starts on this Mac, in the logged-in person's session, without a window:
# the shell, its helper (Electron) and its core, headless, then it ends and leaves nothing
# (docs/shell.md, "The app bundle"). For a Mac the bundle was copied to, run over SSH:
#
#   zsh bundle-probe.sh "/Applications/Cadrega 3.app"
#
# Two runs through `open`, each asked for as a check by the app's one argument, --bundle-check:
# the app makes its own folder (0700, under the system's temporary folder of this user) and
# runs in it, says its folder and `shell: ready <address> <token>` on its standard output, and
# ends when its standard input ends, its folder with it. The second run is started with a
# developer layout's environment and someone's NODE_OPTIONS (a --require that leaves a mark):
# none of it may count, the developer's places stay empty, no mark is left. Each prints the
# switches macOS gave the app (LSEnvironment) and what it said. Then the door to a window on
# another Computer, from the installed app: a word that is no key ends at once with its reason.
# Status 0 only when every run came up as the bundle and nothing was left.
A=${1:-"/Applications/Cadrega 3.app"}
X="$A/Contents/MacOS/${A:t:r}"
[[ -x "$X" ]] || { print -u2 "no app at $A"; exit 2; }
result=0
# This run's own processes, never another installation's (the person's own Cadrega may be running
# from the same path): the shell started as a check (`--bundle-check`, which an app opened by a
# person never is) and every process under it. Nothing else is read.
own() {
  local -a pids next frontier
  local p
  pids=($(pgrep -f "$X --bundle-check"))
  frontier=($pids)
  while (( ${#frontier} )); do
    next=()
    for p in $frontier; do next+=($(pgrep -P $p)); done
    pids+=($next)
    frontier=($next)
  done
  print -l ${(u)pids}
}
# Of PIDs, those still running.
alive() { local p; for p in "$@"; do ps -p $p >/dev/null 2>&1 && print $p; done }
probe() {
  local label=$1
  local H=$(mktemp -d /tmp/cadrega-prova.XXXXXX)
  mkfifo "$H/in"
  # The headless app runs until its stdin ends: held open here before it starts, closed after.
  exec 3<>"$H/in"
  local -a extra
  if [[ $label == developer ]]; then
    mkdir -p "$H/developer/repository/.cadrega" "$H/developer/bots" "$H/developer/chats"
    print -r -- "require('node:fs').appendFileSync('$H/marks.log', process.pid + '\\n');" > "$H/mark.cjs"
    extra=(--env CADREGA_ROOT="$H/developer/repository" --env CADREGA_DATA_DIR="$H/developer/repository/.cadrega"
      --env CADREGA_BOTS_DIR="$H/developer/bots" --env CADREGA_CHATS_DIR="$H/developer/chats"
      --env CADREGA_DESKTOP_LINK="$H/developer/core.sock" --env CADREGA_PROCESS_OWNER=0123:probe
      --env NODE_OPTIONS="--require $H/mark.cjs" --env NODE_EXTRA_CA_CERTS="$H/developer/ca.pem")
  fi
  mkdir -p "$H/home"
  # `open` hands the app the caller's environment: none of a Cadrega's own but what is named
  # here, and the system's PATH.
  ( for v in ${(k)parameters[(R)*export*]}; do case $v in CADREGA_*|CLAUDE_CONFIG_DIR|NODE_*|ELECTRON_*) unset $v;; esac; done
    PATH=/usr/bin:/bin:/usr/sbin:/sbin /usr/bin/open -n -g -j \
      --stdin "$H/in" --stdout "$H/out" --stderr "$H/err" \
      --env HOME="$H/home" "${extra[@]}" \
      "$A" --args --bundle-check )
  local i folder ready
  for i in {1..60}; do grep -qs "^shell: ready" "$H/out" && break; sleep 1; done
  folder=$(sed -n 's/^bundle-check: folder //p' "$H/out" 2>/dev/null | head -1)
  ready=$(grep -s -m1 "^shell: ready" "$H/out")
  print "== $label"
  local -a run=($(own))
  local p
  for p in $run; do
    [[ $(ps -p $p -o command= 2>/dev/null) == "$X "* ]] || continue
    ps eww -p $p -o command= | tr ' ' '\n' | grep -E "^CADREGA_(NATIVE_TIMELINE|DEMO)=" | sed 's/^/ambiente: /'
    break
  done
  print "cartella: $folder"
  print -r -- "$ready" | awk '{print $1, $2, $3, "(token)", $5, $6}'
  grep -sE "could not|failed|panicked|Library not loaded|Symbol not found" "$H/err" | cut -c1-160
  if [[ -z $ready || -z $folder || ! -d $folder || $(stat -f %Lp "$folder") != 700 ]]; then print "NON PRONTA"; result=1; fi
  local url=$(print -r -- "$ready" | awk '{print $3}')
  [[ -n $url ]] && curl -s -o /dev/null -m 5 "$url/" && print "il core risponde" || { print "il core non risponde"; result=1; }
  if [[ $label == developer ]]; then
    [[ -z $(find "$H/developer/repository/.cadrega" "$H/developer/bots" "$H/developer/chats" -mindepth 1 | head -1) ]] && print "cartelle dello sviluppo intatte" || { print "cartelle dello sviluppo toccate"; result=1; }
    # The processes the shell started (helper, core: the helper's executable): ps shows the shell's
    # own as it was started, before it took the variable out of its environment.
    local own=$(for p in $run; do [[ $(ps -p $p -o command= 2>/dev/null) == "$A/Contents/Helpers/"* ]] && ps eww -p $p -o command=; done | grep -c " NODE_OPTIONS=")
    [[ $own == 0 ]] && print "nessun processo dell'app con NODE_OPTIONS" || { print "NODE_OPTIONS in un processo dell'app"; result=1; }
  fi
  exec 3>&-
  local -a left
  for i in {1..20}; do left=($(alive ${(u)run} $(own))); (( ${#left} )) || break; sleep 1; done
  (( ${#left} )) && { ps -o pid=,command= -p ${(j:,:)left}; print "processi rimasti"; result=1; } || print "nessun processo rimasto"
  [[ -n $folder && -e $folder ]] && { print "la cartella del controllo è rimasta"; result=1; }
  [[ -n $(find "$H/home" -mindepth 1 | head -1) ]] && { print "scritto nella HOME data"; result=1; }
  [[ -e "$H/marks.log" ]] && { print "NODE_OPTIONS eseguito da un processo dell'app"; result=1; }
  [[ $H == /tmp/cadrega-prova.* ]] && rm -rf "$H"
}
probe check
probe developer
# The door to a window on another Computer: a word that is no key ends at once, with its reason.
said=$(HOME=/nonexistent "$X" --computer not-a-key 2>&1 >/dev/null); code=$?
print "== porta (--computer)"
print -r -- "$said" | head -2
[[ $code == 2 && ( $said == *"this window does not open"* || $said == *"nothing opens"* ) ]] || { print "la porta non rifiuta"; result=1; }
exit $result
