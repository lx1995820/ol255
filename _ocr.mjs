import sharp from 'sharp';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const DIR='C:/Users/aiqing/Desktop/ol2/锦标赛板块/1214';
const OUT='../_analysis/t25-ocr.json';
const BASE='https://ol255.com';
const H={'content-type':'application/json','origin':BASE};
const lj=await (await fetch(BASE+'/api/admin/login',{method:'POST',headers:H,body:JSON.stringify({email:'1780875994@qq.com',password:'qqcf258..'})})).json();
const AUTH={...H,authorization:'Bearer '+lj.token};
const files=readdirSync(DIR).filter(f=>/\.(png|jpg|jpeg)$/i.test(f)).sort();
const out=[];
for(const [i,f] of files.entries()){
  const buf=await sharp(join(DIR,f)).resize({width:1500,withoutEnlargement:true}).jpeg({quality:82}).toBuffer();
  const image='data:image/jpeg;base64,'+buf.toString('base64');
  let res=null,err=null;
  for(const attempt of [1,2]){
    try{
      const r=await fetch(BASE+'/api/admin/recognize',{method:'POST',headers:AUTH,body:JSON.stringify({image,resolve:attempt===2})});
      const j=await r.json();
      if(j.error){err=`${r.status} ${j.error}`;}else{res=j;break;}
    }catch(e){err=String(e && e.message || e);}
    await new Promise(r=>setTimeout(r,1200));
  }
  out.push({index:i+1,file:f,b64KB:(buf.length/1024)|0,rows:res?.rows||[],warnings:res?.warnings||[],autoClaims:res?.autoClaims||[],error:err});
  console.log(`[${i+1}/${files.length}] ${f} ${res?('rows='+res.rows.length):'ERR '+err}`);
  writeFileSync(OUT, JSON.stringify(out,null,2));
}
console.log('完成，写入',OUT);
