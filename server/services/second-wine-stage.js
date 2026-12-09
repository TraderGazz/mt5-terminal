export function inspectSecondWineStage(old,working){
 if(old.Name!=='/mt5-terminal-mt52'||working.Name!=='/mt5-account-test-display')throw Error('Only the second terminal may be staged');
 const profile=old.Mounts.find(m=>m.Destination==='/root/.mt5');
 if(profile?.Type!=='volume'||profile.Source!=='/var/lib/docker/volumes/mt5-terminal-2_mt5_wine2/_data')throw Error('Unexpected second terminal profile volume');
 const data=old.Mounts.find(m=>m.Destination==='/opt/data');
 if(data?.Source!=='/var/www/terminal2/mt5/container/data')throw Error('Unexpected second terminal data directory');
 if(!/^sha256:[a-f0-9]{64}$/.test(working.Image||''))throw Error('Expected the verified working image ID');
 const password=old.Config.Env.find(s=>s.startsWith('VNC_PASSWORD='));
 if(!password||!password.slice(13)||/[\r\n]/.test(password))throw Error('Valid existing VNC password required');
 return {profile:profile.Source,data:data.Source,image:working.Image,password};
}
export function secondWineLaunchScript(){return String.raw`#!/bin/bash
set -eu
export DISPLAY=:1
export WINEPREFIX=/root/.mt5
export WINEDLLOVERRIDES="\${WINEDLLOVERRIDES:+$WINEDLLOVERRIDES;}mscoree="
mkdir -p /root/.vnc
printf '%s\n' "$VNC_PASSWORD" | vncpasswd -f > /root/.vnc/passwd
chmod 600 /root/.vnc/passwd
if ! xdpyinfo -display :1 >/dev/null 2>&1; then
  if pgrep -x Xvfb >/dev/null; then exit 1; fi
  rm -f -- /tmp/.X1-lock /tmp/.X11-unix/X1
fi
Xvfb :1 -screen 0 1440x900x24 -nolisten tcp -ac &
ready=false
for attempt in $(seq 1 20); do
  if xdpyinfo -display :1 >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
[ "$ready" = true ] || exit 1
dbus-launch --exit-with-session startxfce4 &
x11vnc -display :1 -rfbauth /root/.vnc/passwd -rfbport 5901 -localhost -forever -shared &
websockify --web=/usr/share/novnc 6080 localhost:5901 &
# Preserve the second account's own startup.ini, profiles and expert permissions.
wine 'C:\Program Files\MetaTrader 5 Alfa-Forex\terminal64.exe' /portable '/config:C:\Program Files\MetaTrader 5 Alfa-Forex\startup.ini' &
wait
`.replace('\\${','${');}
