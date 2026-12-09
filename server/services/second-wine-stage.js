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

export function prepareSecondStartup(data,environment){
 const env=Object.fromEntries(environment.map(line=>{const i=line.indexOf('=');return [line.slice(0,i),line.slice(i+1)];}));
 const login=env.MT5_LOGIN;
 if(login!=='2000138708')throw Error('Second container must configure MT5_LOGIN=2000138708');
 // Prefer the configured read-only credential; never borrow the first account password.
 const password=env.MT5_INVESTOR_PASSWORD||env.MT5_PASSWORD;
 if(!password)throw Error('Second account password is not configured in the container; original profile unchanged');
 const utf16=data[0]===255&&data[1]===254;
 const text=utf16?data.subarray(2).toString('utf16le'):data.toString('utf8');
 const lines=text.split(/\r?\n/);const sections=[];
 for(let i=0;i<lines.length;i++)if(/^\s*\[Common\]\s*$/i.test(lines[i]))sections.push(i);
 if(sections.length!==1)throw Error('Expected exactly one Common section in startup.ini');
 const start=sections[0];let end=start+1;while(end<lines.length&&!/^\s*\[/.test(lines[end]))end++;
 const common=lines.slice(start+1,end);
 const server=env.MT5_SERVER||common.map(line=>line.match(/^\s*Server\s*=\s*(.*?)\s*$/i)).find(Boolean)?.[1];
 if(!server)throw Error('Second account server is not configured');
 for(const value of [password,server])if(/[\r\n\0]/.test(value))throw Error('Invalid multiline account configuration');
 for(const [key,value] of Object.entries({Login:login,Password:password,Server:server})){
  const pattern=new RegExp('^\\s*'+key+'\\s*=','i');const matches=common.map((line,i)=>pattern.test(line)?i:-1).filter(i=>i>=0);
  if(matches.length>1)throw Error('Duplicate account setting in startup.ini');
  if(matches.length)common[matches[0]]=key+'='+value;else common.push(key+'='+value);
 }
 const updated=[...lines.slice(0,start+1),...common,...lines.slice(end)].join('\r\n');
 const content=utf16?Buffer.concat([Buffer.from([255,254]),Buffer.from(updated,'utf16le')]):Buffer.from(updated,'utf8');
 return {login,content};
}
