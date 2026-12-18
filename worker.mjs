const file = 'responses.json';
const fields = {
  name:'Аты-жөні / Ф. И. О.',region:'Өңір / Регион',school:'Мектеп / Школа',
  subject:'Пән / Предмет',grade:'Сынып / Классы',language:'Оқыту тілі / Язык обучения',
  experience:'Стаж (лет)',students:'Оқушы саны',age:'Жасы',mastery:'Уровень педагогического мастерства',
  q1:'1. Использование платформы',q2:'2. Учебные материалы',q3:'3. Адаптация',
  q4:'4. Изменения',q5:'5. Совет коллеге',english:'6. Английский язык',
  share:'6. Готовность поделиться опытом',tools:'7. Инструменты',tasks:'7. Задачи Codex/Work',
  products:'7. Типы проектов',project:'7. Пример проекта',
};
const required = new Set(['name','region','school','subject','q1','q2','q3','q4','q5','english','share']);
const options = {
  tools:['ChatGPT чаты','Codex','Work'],
  products:['Сайт немесе веб-бет','Білім беру платформасы немесе басқа платформа','Чат-бот немесе ЖИ көмекшісі','Веб-қосымша немесе сервис','Басқа ЖИ өнімі','Әзірге аталғандардың ешқайсысын жасап көрмедім'],
};
const english = ['A1','A2','B1','B2','C1','C2','Деңгейімді білмеймін'];
const limits = {experience:80,students:99999,age:120};
const baseHeaders = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json = (body,status=200) => Response.json(body,{status,headers:baseHeaders});
const invalid = () => {throw new TypeError('Invalid survey response');};

function validate(payload) {
  if (!payload || typeof payload.id !== 'string' || !/^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(payload.id)) invalid();
  if (!['kk','ru'].includes(payload.language) || !payload.answers || typeof payload.answers !== 'object' || Array.isArray(payload.answers)) invalid();
  const row = {id:payload.id,submitted_at:new Date().toISOString(),form_language:payload.language};
  for (const key of Object.keys(fields)) {
    const value = payload.answers[key];
    if (Object.hasOwn(options,key)) {
      if (!Array.isArray(value) || value.some(item=>!options[key].includes(item)) || new Set(value).size!==value.length) invalid();
      if (key==='products' && value.length>1 && value.includes(options.products.at(-1))) invalid();
      row[key]=value;
      continue;
    }
    const text = value ?? '';
    if (typeof text!=='string' || [...text].length>(key in {q1:1,q2:1,q3:1,q4:1,q5:1,share:1,tasks:1,project:1}?6000:180)) invalid();
    const clean = text.trim();
    if ((required.has(key)&&!clean) || (key==='english'&&!english.includes(clean))) invalid();
    if (Object.hasOwn(limits,key) && clean && (!/^\d{1,5}$/.test(clean)||Number(clean)>limits[key])) invalid();
    row[key]=clean;
  }
  return row;
}

async function save(bucket,row) {
  for (let attempt=0;attempt<12;attempt++) {
    const current = await bucket.get(file);
    const rows = current ? await current.json() : [];
    if (rows.some(entry=>entry.id===row.id)) return true;
    rows.push(row);
    const onlyIf = current ? {etagMatches:current.etag} : {etagDoesNotMatch:'*'};
    const result = await bucket.put(file,JSON.stringify(rows),{onlyIf,httpMetadata:{contentType:'application/json'}});
    if (result) return true;
    await new Promise(resolve=>setTimeout(resolve,15+Math.random()*45));
  }
  return false;
}

function csv(rows) {
  const escape = value=>{
    let cell=Array.isArray(value)?value.join(' | '):String(value??'');
    if (/^\s*[=+\-@]|^[\t\r\n]/.test(cell)) cell="'"+cell;
    return '"'+cell.replaceAll('"','""')+'"';
  };
  return '\uFEFF'+[['Время отправки (UTC)','Язык анкеты',...Object.values(fields)],
    ...rows.map(row=>[row.submitted_at,row.form_language,...Object.keys(fields).map(key=>row[key])])]
    .map(row=>row.map(escape).join(',')).join('\r\n');
}

const organizer = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Выгрузка анкет BilimAI</title>
<style>body{font:1.1rem system-ui;background:#eaf3f1;color:#10282b;margin:0;padding:2rem}main{margin:2rem auto;max-width:540px;padding:2rem;background:#fff;border-radius:18px}input,button{font:inherit;padding:.65rem;margin:.35rem 0;border-radius:.5rem}input{box-sizing:border-box;width:100%;border:1px solid #688}button{background:#076451;color:#fff;border:0;cursor:pointer}</style>
<main><h1>Выгрузка анкет</h1><form method="post" action="../api/export" accept-charset="UTF-8">
<label>Ключ организатора<input type="password" name="key" required autocomplete="off"></label>
<button name="format" value="csv">Скачать CSV</button>
<button name="format" value="json">Скачать JSON</button></form></main></html>`;

async function matchesKey(value,secret) {
  if (typeof value!=='string'||typeof secret!=='string'||!secret||value.length!==secret.length) return false;
  const encoder=new TextEncoder();
  const [a,b]=await Promise.all([value,secret].map(item=>crypto.subtle.digest('SHA-256',encoder.encode(item))));
  const first=new Uint8Array(a),second=new Uint8Array(b);
  let diff=0;
  for (let i=0;i<first.length;i++) diff|=first[i]^second[i];
  return diff===0;
}

export default {
  async fetch(request,env) {
    const path=new URL(request.url).pathname;
    if (request.method==='GET' && ['/', '/index.html'].includes(path)) return new Response(questionnaire,{headers:{...baseHeaders,'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"}});
    if (request.method==='GET' && ['/organizer','/organizer/'].includes(path)) return new Response(organizer,{headers:{...baseHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"}});
    if (request.method==='POST' && path==='/api/responses') {
      let row;
      try {
        if (request.headers.get('Content-Type')?.split(';')[0]!=='application/json') return json({saved:false},415);
        const text=await request.text();
        if (text.length>100000) return json({saved:false},413);
        row=validate(JSON.parse(text));
      } catch {
        return json({saved:false},400);
      }
      try {
        return await save(env.BUCKET,row) ? json({saved:true}) : json({saved:false},503);
      } catch {
        return json({saved:false},503);
      }
    }
    if (request.method==='POST' && path==='/api/export') {
      const data=new URLSearchParams(await request.text());
      const secret=await env.SECRET_SURVEY_EXPORT_KEY?.get();
      if (!await matchesKey(data.get('key'),secret)) return new Response('Неверный ключ организатора.',{status:403,headers:{...baseHeaders,'Content-Type':'text/plain; charset=utf-8'}});
      const current=await env.BUCKET.get(file);
      const rows=current?await current.json():[];
      const isCsv=data.get('format')==='csv';
      if (!isCsv && data.get('format')!=='json') return json({error:'Invalid format'},400);
      return new Response(isCsv?csv(rows):JSON.stringify(rows,null,2),{headers:{...baseHeaders,'Content-Type':isCsv?'text/csv; charset=utf-8':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="responses.'+(isCsv?'csv':'json')+'"'}});
    }
    return new Response('Not found',{status:404,headers:baseHeaders});
  },
};
