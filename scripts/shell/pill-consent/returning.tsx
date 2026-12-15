// Sol's two logic tests of the third review (third-adapted.test.ts), rendered through React DOM
// instead of calling PillAsk as a plain function, which cannot host the hooks of ConsentButton.
// Their scenarios are kept: draw A, 500 ms, then B, then A; a click at once sends nothing, a
// click 500 ms after A's return sends it once. The clock is Date.now, held by the page.
(window as any).runReview=async()=>{
 const nativeNow=Date.now;let clock=nativeNow();Date.now=()=>clock;
 const out:any[]=[];function check(name:string,pass:boolean,detail:any){out.push({name,pass,detail})}
 const host=document.createElement('div');host.className='pl-root';document.body.append(host);const root=createRoot(host);
 const permission=(id:string,chat:string,detail:string)=>({approval:{id,conversationId:chat,runId:'run',title:'Allow command?',detail,resource:detail,options:[{id:'once',scope:'once',allow:true,label:'Consenti'}]},ask:{chat,kind:'permission',approval:id,question:'summary'}});
 const requests:any[]=[];const client={request:(r:any)=>{requests.push(r);return Promise.resolve()},error:{set(){}}};
 const draw=(p:any)=>{flushSync(()=>root.render(<PillAsk client={client} item={{kind:'ask',ask:p.ask}} conversations={[]} approvals={[p.approval]} onOpen={()=>{}}/>));return host.querySelector<HTMLButtonElement>('button.is-main')};
 {
  requests.length=0;const a=permission('return-A','third-review-return','echo safe'),b=permission('non-inline-B','third-review-return','echo ‮hidden‬');
  draw(a);clock+=500;const middle=draw(b);const onlyOpen=middle?.textContent==='Apri';clock+=10;const returned=draw(a)!;returned.click();const atOnce=requests.length;clock+=500;returned.click();
  check('returning armed A after non-inline B must wait a fresh 500 ms',onlyOpen&&atOnce===0&&requests.length===1&&requests[0].id==='return-A',{onlyOpen,sentAtOnce:atOnce,requests:[...requests]});
 }
 {
  requests.length=0;const a=permission('slot-A','third-review-chat-A','echo A'),b=permission('slot-B','third-review-chat-B','echo B');
  draw(a);clock+=500;draw(b);clock+=500;const returned=draw(a)!;returned.click();const atOnce=requests.length;clock+=500;returned.click();
  check('returning a chat to the same slot must not reuse its historical arming time',atOnce===0&&requests.length===1&&requests[0].id==='slot-A',{sentAtOnce:atOnce,requests:[...requests]});
 }
 Date.now=nativeNow;flushSync(()=>root.unmount());host.remove();return out;
};
