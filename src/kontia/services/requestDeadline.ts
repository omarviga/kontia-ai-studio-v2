/** A bounded read, including delays before fetch starts (e.g. session refresh locks). */
export async function requestDeadline<T>(run:(signal:AbortSignal)=>PromiseLike<T>,options:{timeoutMs:number;signal?:AbortSignal;timeoutMessage:string}):Promise<T>{
 const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;let abort:()=>void=()=>{};
 const failure=new Promise<never>((_,reject)=>{
  abort=()=>{controller.abort();reject(new DOMException('Consulta cancelada','AbortError'));};
  if(options.signal?.aborted){abort();return;}
  options.signal?.addEventListener('abort',abort,{once:true});
  timer=setTimeout(()=>{reject(new Error(options.timeoutMessage));controller.abort();},options.timeoutMs);
 });
 try{if(controller.signal.aborted)return await failure;return await Promise.race([Promise.resolve().then(()=>run(controller.signal)),failure]);}
 finally{if(timer!==undefined)clearTimeout(timer);options.signal?.removeEventListener('abort',abort);}
}
