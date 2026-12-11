const fs=require('node:fs');const path=require('node:path');const {execFileSync}=require('node:child_process');
function traverse(dir){let files=[];for(const item of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,item.name);if(item.isDirectory())files.push(...traverse(p));else if(p.endsWith('.js'))files.push(p);}return files;}
const files=['index.js',...traverse('src'),...traverse('tests'),...traverse('scripts')];for(const file of files)execFileSync(process.execPath,['--check',file],{stdio:'pipe'});console.log(`✓ Đã kiểm tra cú pháp ${files.length} file JS`);
