type Point={pointerId:number;pointerType:string;isPrimary:boolean;clientX:number;clientY:number};
// Safari may deliver pointer events without synthesizing click after a scroll.
// Activate only an unmoved short touch; leave mouse/keyboard/link modifiers native.
export function createTabTap(){
 let down:{to:string;id:number;x:number;y:number;at:number;moved:boolean}|null=null;
 let handled:{to:string;until:number}|null=null;
 return {
  start(to:string,p:Point,at=Date.now()){
   down=p.isPrimary&&['touch','pen'].includes(p.pointerType)?{to,id:p.pointerId,x:p.clientX,y:p.clientY,at,moved:false}:null;
  },
  move(p:Point){if(down&&down.id===p.pointerId&&Math.hypot(p.clientX-down.x,p.clientY-down.y)>12)down.moved=true;},
  cancel(){down=null;},
  finish(to:string,p:Point,at=Date.now()){
   const start=down;down=null;
   if(!start||start.to!==to||start.id!==p.pointerId||start.moved||at-start.at>700||at<start.at||Math.hypot(p.clientX-start.x,p.clientY-start.y)>12)return false;
   handled={to,until:at+700};return true;
  },
  ignoreClick(to:string,detail:number,at=Date.now()){
   if(detail===0||!handled||handled.to!==to||at>handled.until)return false;
   handled=null;return true;
  },
 };
}
