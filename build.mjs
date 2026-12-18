import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
const html=await readFile('index.html','utf8');
const worker=await readFile('worker.mjs','utf8');
await mkdir('dist/server',{recursive:true});
await mkdir('dist/.openai',{recursive:true});
await writeFile('dist/server/index.js','const questionnaire = '+JSON.stringify(html)+';\n'+worker);
await copyFile('.openai/hosting.json','dist/.openai/hosting.json');
