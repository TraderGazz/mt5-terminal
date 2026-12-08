import {cp,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
export async function retainMobileAssets(previous,next){
 if(resolve(previous)===resolve(next))throw Error('Use a new client release directory');
 try{await stat(join(previous,'assets'));}catch(e){if(e.code==='ENOENT')return;throw e;}
 // Hash filenames identify immutable content. Preserve the newly built version on collisions.
 await cp(join(previous,'assets'),join(next,'assets'),{recursive:true,force:false,errorOnExist:false});
}
