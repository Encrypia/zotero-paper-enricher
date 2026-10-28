import { TaskCancelledError } from '../../../core/cancellation.js';

/** Only reuse a work response within the current job; never persist it or a key. */
export function createTaskResponseCache<T>() {
  const tasks = new WeakMap<AbortSignal, Map<string, {credential:string|null; promise:Promise<T>}>>();
  return (signal:AbortSignal, url:string, credential:string|null, load:()=>Promise<T>):Promise<T> => {
    if(signal.aborted)return Promise.reject(new TaskCancelledError());
    let entries=tasks.get(signal);
    if(!entries){entries=new Map();tasks.set(signal,entries);signal.addEventListener('abort',()=>tasks.delete(signal),{once:true});}
    const old=entries.get(url);
    if(old&&old.credential===credential)return old.promise;
    const entry={credential,promise:Promise.resolve().then(load)};
    entries.set(url,entry);
    void entry.promise.catch(()=>{if(entries!.get(url)===entry)entries!.delete(url)});
    return entry.promise;
  };
}
