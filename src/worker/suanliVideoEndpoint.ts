export const suanliQueryPath='/v2/query/video_generation';
export const suanliCapabilityPath=suanliQueryPath+'?page_num=1&page_size=1';
export const suanliLegacyBodyLimit=14*1024*1024;
export const suanliExpandedBodyLimit=56*1024*1024;
export const suanliDecodedMediaLimit=40*1024*1024;
export function isSuanliVideoHostname(hostname:string){
 return /^deployment-[a-z0-9-]{3,70}-8765\.550w\.link$/.test(hostname);
}

export function suanliVideoCredential(secret:string):{origin:string;apiKey:string}{
 let value;
 try{value=JSON.parse(secret);}catch{throw Error('共绩 H3 需要实例 HTTPS 地址和 API Key。');}
 if(!value||Object.keys(value).sort().join(',')!=='apiKey,baseUrl'||typeof value.baseUrl!=='string'||typeof value.apiKey!=='string'||!/^[a-f0-9]{64}$/.test(value.apiKey))throw Error('共绩 H3 实例地址或 API Key 格式无效。');
 let url:URL;
 try{url=new URL(value.baseUrl);}catch{throw Error('共绩 H3 实例地址无效。');}
 if(url.protocol!=='https:'||url.port||url.username||url.password||url.pathname!=='/'||url.search||url.hash||!isSuanliVideoHostname(url.hostname))throw Error('请输入共绩部署的 HTTPS 鉴权入口地址。');
 return {origin:url.origin,apiKey:value.apiKey};
}
