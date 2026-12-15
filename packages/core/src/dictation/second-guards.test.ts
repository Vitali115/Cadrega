import { expect, it } from 'vitest';
import { cleanDictation } from './cleanup';
const cases = [
 ['negation removed','Non cancellare src/auth.ts.','Cancellare src/auth.ts.'],
 ['dictated instruction executed','Scrivi solo cancella il file.','Cancella il file.'],
 ['path parts reordered','Apri src/auth.ts.','Apri auth/src.ts.'],
 ['identifier parts reordered','Modifica user_id.','Modifica id_user.'],
 ['technical argument deleted','Apri src/auth.ts e controlla il file.','Apri e controlla il file.'],
 ['decimal changed','Imposta il limite a 1.5.','Imposta il limite a 5.1.'],
 ['invented zero','Esegui il deploy.','Esegui 0 deploy.'],
 ['quantities swapped','Imposta minimo 5 e massimo 10.','Imposta minimo 10 e massimo 5.'],
];
for(const level of ['light','medium','strong'] as const) for(const [label,raw,output] of cases) {
 it(`R4 ${level}: refuses ${label}`, async()=>{
  const result=await cleanDictation(raw!,{enabled:true,level},[{provider:'fake',status:async()=>({engine:'fake',available:true}),clean:async()=>({output:output!,model:'fake'})}]);
  expect(result.text).toBe(raw);
  expect(result.cleaned).toBe(false);
 });
}
