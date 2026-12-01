#!/usr/bin/env bash
# Restages the three README screenshots on this Session's spike and writes them to docs/screenshots/.
# Run from anywhere: bash .cursor/skills/verify-manor/stubs/readme-screenshots.sh
set -e
cd "$(dirname "$0")/../../../.."
S=.cursor/skills/verify-manor/stubs
OUT=docs/screenshots
C=".cursor/skills/verify-manor/control-manor.mjs"
export MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/desktop-browser.js
q() { node $C "$@" >/dev/null; }
send() { q fill --composer --value "$1"; q press --key Enter; sleep 4; q wait-settle; }
ORIGIN=$(node $C launch --fresh | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).origin))')
DATA=$(node $C doctor | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).dataDir))')
trap 'rm -f "$DATA/home/mock-replies.json"' EXIT
cp $S/readme-replies.json "$DATA/home/mock-replies.json"
q resize --width 1440 --height 900; q scheme --value dark
node $S/readme-roster.mjs "$ORIGIN"
q home
# Project thread with two Sessions
q click --role button --name Sessions --exact --within navigation
q click --role button --name "Settle New Session" --exact
q click --role button --name "Add a project thread" --exact
q click --role menuitem --name "New project thread"
q fill --role textbox --name Name --exact --value "Website relaunch"
q click --role button --name "Create project thread" --exact
sleep 3; q wait-settle
for task in "Draft the homepage copy in three tones. Done when each tone has a headline, an intro and a call to action." "Shortlist the hero photos from the shoot. Done when the shortlist is in the project folder."; do
  send "mock start work nobody: $task"
  q click --role button --name Accept --exact; sleep 3; q wait-settle
done
q resize --width 1000 --height 800
q click --role button --name Sessions --exact --within banner
q click --role button --name "Open Draft the homepage copy in three tones" --exact
send "Start with the warm tone, the client liked that one in the workshop."
q click --role button --name Back --exact --within banner; sleep 1
q click --role button --name Sessions --exact --within banner
q click --role button --name "Open Shortlist the hero photos from the shoot" --exact
send "Pick at most eight, all in landscape."
q resize --width 1440 --height 900
q click --role button --name "Open project thread Website relaunch"; sleep 1; q wait-settle
send "Where do we stand? The client wants the new homepage live before the 15th."
q click --role button --name Sessions --exact --within banner --nth 0; sleep 1
q screenshot --path $OUT/project-thread.png
# Standalone Session
q click --role button --name "New session" --exact; sleep 1
q click --role button --name "Don't work in a project" --exact
send "Compare the three offsite venues for the team day in March. Keep it to price, travel time and the catch."
q screenshot --path $OUT/standalone-session.png
# One exchange per agent, so every chat row carries a last-message line
q click --role button --name Agents --exact --within navigation
dm() { q click --role button --name "$1" --within navigation --within-name "Agents navigation"; sleep 1; send "$2"; }
dm "Luca" "Find a train to Antwerp on Friday morning, back on Sunday."
dm "Theo" "How much did we spend on software this quarter?"
dm "Ada" "Tighten the newsletter intro, it rambles."
dm "Iris" "Make the workshop slides match the new brand colours."
dm "Smith" "Why is the contact form on the site not sending?"
dm "Sage" "Find three recent studies on four day work weeks."
dm "Juno" "Move my 3pm call with the printer to tomorrow."
# DM
q click --role button --name "Marlow Chief of staff"; sleep 1
send "Plan my week. The client workshop is on Thursday and I want two mornings for deep work."
send "Yes, and keep Wednesday afternoon free."
q screenshot --path $OUT/agent-dm.png
rm -f $OUT/*.preview.png
echo "Wrote $OUT"
