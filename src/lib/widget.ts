/**
 * The page a ```widget block draws in: the model's HTML, CSS and JavaScript inside a document with
 * the app's colours and base styles, a small `clanker` API for talking to the chat, and a content
 * security policy that keeps it to a few script CDNs.
 */

/** The page's origin. Not a real site: it only gives the page a secure origin of its own. */
export const WIDGET_BASE_URL = 'https://widget.clanker.local/';

/** Libraries can load from these. Requests anywhere else (fetch, XHR, scripts) are refused. */
const CDNS = ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com', 'https://unpkg.com', 'https://esm.sh'];

// Images and media may come from any https URL, as markdown images in the reply already can.
const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: ${CDNS.join(' ')}`,
  `style-src 'unsafe-inline' ${CDNS.join(' ')} https://fonts.googleapis.com`,
  `font-src data: ${CDNS.join(' ')} https://fonts.gstatic.com`,
  'img-src data: blob: https:',
  'media-src data: blob: https:',
  `connect-src ${CDNS.join(' ')}`,
  'worker-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const KATEX = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist';

/** TeX delimiters that make the page load KaTeX: $$…$$, \[…\] and \(…\). */
const HAS_MATH = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)/;

type Palette = Record<string, string>;

const DARK: Palette = {
  bg: '#000000',
  surface: '#171717',
  'surface-2': '#242424',
  'surface-3': '#333333',
  border: '#333333',
  text: '#ECECEC',
  'text-2': '#B4B4B4',
  'text-3': '#8E8E8E',
  accent: '#3C6CF0',
  'accent-text': '#93B1FF',
  link: '#7AB7FF',
  blue: '#60A5FA',
  'blue-bg': 'rgba(96,165,250,0.15)',
  green: '#4ADE80',
  'green-bg': 'rgba(74,222,128,0.14)',
  amber: '#FBBF24',
  'amber-bg': 'rgba(251,191,36,0.15)',
  red: '#F87171',
  'red-bg': 'rgba(248,113,113,0.15)',
  purple: '#C084FC',
  'purple-bg': 'rgba(192,132,252,0.15)',
  teal: '#2DD4BF',
  'teal-bg': 'rgba(45,212,191,0.14)',
  pink: '#F472B6',
  'pink-bg': 'rgba(244,114,182,0.15)',
};

const LIGHT: Palette = {
  bg: '#FFFFFF',
  surface: '#F7F7F7',
  'surface-2': '#EEEEEE',
  'surface-3': '#E0E0E0',
  border: '#E5E5E5',
  text: '#0D0D0D',
  'text-2': '#5D5D5D',
  'text-3': '#8F8F8F',
  accent: '#3C6CF0',
  'accent-text': '#3C6CF0',
  link: '#2964AA',
  blue: '#2563EB',
  'blue-bg': '#EAF1FF',
  green: '#15803D',
  'green-bg': '#E7F6EC',
  amber: '#B45309',
  'amber-bg': '#FFF3DC',
  red: '#DC2626',
  'red-bg': '#FDECEC',
  purple: '#7C3AED',
  'purple-bg': '#F2ECFF',
  teal: '#0F766E',
  'teal-bg': '#E2F6F3',
  pink: '#DB2777',
  'pink-bg': '#FCE8F3',
};

const BASE_CSS = `
*{box-sizing:border-box}
html{height:auto;-webkit-text-size-adjust:100%}
html,body{margin:0;padding:0;background:transparent;color:var(--text);font:15px/1.5 -apple-system,system-ui,Roboto,"Segoe UI",sans-serif;-webkit-tap-highlight-color:transparent;overflow-wrap:break-word}
/* The widget can use .card or .stack on the mount itself, or supply its own #root. */
:where(body > #root){display:flow-root;padding:1px}
h1,h2,h3,h4{margin:.6em 0 .35em;line-height:1.25;font-weight:650}
h1{font-size:22px}h2{font-size:19px}h3{font-size:17px}h4{font-size:15px}
p{margin:.5em 0}
ul,ol{margin:.4em 0;padding-left:1.4em}
li{margin:.2em 0}
small,.muted{color:var(--text-2)}
.faint{color:var(--text-3)}
a{color:var(--link)}
b,strong{font-weight:650}
code,kbd,pre{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.9em}
code{background:var(--surface-2);padding:.1em .35em;border-radius:5px}
pre{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:10px 12px;overflow-x:auto}
pre code{background:none;padding:0}
hr{border:0;border-top:1px solid var(--border);margin:14px 0}
table{border-collapse:collapse;width:100%;font-size:14px}
th{text-align:left;font-weight:600}
th,td{padding:8px 10px 8px 0;border-bottom:1px solid var(--border);vertical-align:top}
.scroll-x{overflow-x:auto}
img,video{max-width:100%;border-radius:12px}
svg{max-width:100%;height:auto}
svg text:not([fill]):not([class]){fill:var(--text)}
button{font:inherit;font-size:14px;font-weight:600;color:var(--text);background:var(--surface-2);border:1px solid var(--border);border-radius:999px;padding:9px 16px;cursor:pointer;touch-action:manipulation;transition:transform .08s,opacity .08s}
button:active{transform:scale(.97);opacity:.75}
button.primary{background:var(--text);color:var(--bg);border-color:var(--text)}
button:disabled{opacity:.4}
input,textarea,select{font:inherit;color:var(--text);background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:10px 12px;width:100%;outline:none}
input:focus,textarea:focus,select:focus{border-color:var(--accent)}
textarea{min-height:76px;resize:vertical}
input::placeholder,textarea::placeholder{color:var(--text-3)}
input[type=checkbox],input[type=radio]{width:20px;height:20px;padding:0;margin:0;flex:none;accent-color:var(--accent)}
input[type=radio]{-webkit-appearance:none;appearance:none;border:1.5px solid var(--text-3);border-radius:50%;background:transparent}
input[type=radio]:checked{border-color:var(--text);background:radial-gradient(circle,var(--bg) 0 3px,var(--text) 3.5px)}
input[type=range]{-webkit-appearance:none;appearance:none;background:transparent;border:0;padding:0;height:40px;touch-action:none}
input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:3px;background:var(--surface-3)}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:26px;height:26px;margin-top:-10px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.4)}
label{display:flex;align-items:center;gap:10px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:16px;margin:10px 0}
@media (min-width:600px) and (pointer:fine){
  .card{padding:clamp(20px,3vw,28px)}
  :where(body > #root) > .card:only-child{margin-block:0}
}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.stack{display:flex;flex-direction:column;gap:10px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}
.chip{display:inline-block;padding:4px 11px;border-radius:999px;background:var(--surface-2);font-size:13px;font-weight:550}
.good{color:var(--green)}
.bad{color:var(--red)}
.between{display:flex;justify-content:space-between;align-items:center;gap:10px}
.label{font-size:13px;color:var(--text-2)}
.big{font-size:26px;font-weight:700;line-height:1.15}
.huge{font-size:44px;font-weight:700;line-height:1.05;letter-spacing:-.5px}
.badge{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:650;background:var(--surface-3);color:var(--text-2);white-space:nowrap}
.badge.blue{background:var(--blue-bg);color:var(--blue)}.badge.green{background:var(--green-bg);color:var(--green)}
.badge.amber{background:var(--amber-bg);color:var(--amber)}.badge.red{background:var(--red-bg);color:var(--red)}
.badge.purple{background:var(--purple-bg);color:var(--purple)}
.panel{background:var(--surface-2);border-radius:12px;padding:12px 14px;margin:10px 0}
.stat{background:var(--surface-2);border-radius:12px;padding:12px 14px}
.progress{height:8px;border-radius:4px;background:var(--surface-3);overflow:hidden;margin:8px 0}
.progress>i{display:block;height:100%;width:0;border-radius:inherit;background:var(--c,var(--green));transition:width .3s}
.pills{display:grid;grid-template-columns:repeat(auto-fill,minmax(62px,1fr));gap:6px;margin:10px 0}
.pill{min-height:34px;padding:6px 8px;font-size:13px;background:transparent;border:1px solid var(--surface-3);color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pill.on{background:var(--surface-3);color:var(--text)}
.pill.done{border-color:var(--green);color:var(--green)}
.pill.warn{border-color:var(--amber);color:var(--amber)}
.pill.bad{border-color:var(--red);color:var(--red)}
.pill.done.on,.pill.warn.on,.pill.bad.on{background:var(--surface-3)}
label.option{padding:9px 10px;margin:2px -10px;border-radius:12px;cursor:pointer;min-height:44px}
label.option.right{background:var(--green-bg)}
label.option.wrong{background:var(--red-bg)}
.ring{position:relative;flex:none;width:96px;height:96px;display:grid;place-items:center;font-size:18px;font-weight:700}
.ring::before{content:"";position:absolute;inset:0;border-radius:50%;background:conic-gradient(var(--c,var(--green)) calc(var(--p,0)*1%),var(--surface-3) 0);-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 9px),#000 calc(100% - 8px));mask:radial-gradient(farthest-side,transparent calc(100% - 9px),#000 calc(100% - 8px))}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(56px,1fr));gap:6px;margin:10px 0}
.tile{background:var(--surface-2);border-radius:10px;padding:8px 4px;text-align:center;font-size:13px;line-height:1.35}
button.block{display:block;width:100%;margin:8px 0}
.katex-display{overflow-x:auto;overflow-y:hidden;padding:2px 0}
`;

// Runs before the widget's own markup and scripts. Messages go to the app as JSON; the app checks
// them (a send or a copy is only honoured right after the user touched the widget) and shows an
// error under the card when it can't honour one.
export const BRIDGE = `
(function(){
  var post=function(m){try{window.ReactNativeWebView.postMessage(JSON.stringify(m))}catch(e){}};
  var boot=window.__clankerBoot||{};
  var saveTimer=null,mathLoad=null,last=-1;
  function measure(){
    var r=document.getElementById('root');
    if(!r)return;
    var h=Math.ceil(r.getBoundingClientRect().height);
    if(h!==last){last=h;post({type:'height',height:h})}
  }
  function loadMath(){
    if(window.renderMathInElement)return Promise.resolve();
    if(mathLoad)return mathLoad;
    mathLoad=new Promise(function(resolve,reject){
      var css=document.createElement('link');css.rel='stylesheet';css.href='${KATEX}/katex.min.css';css.onload=measure;document.head.appendChild(css);
      var add=function(src,next){var s=document.createElement('script');s.src=src;s.onload=next;s.onerror=function(){reject(new Error('KaTeX could not load'))};document.head.appendChild(s)};
      add('${KATEX}/katex.min.js',function(){add('${KATEX}/contrib/auto-render.min.js',resolve)});
    });
    return mathLoad;
  }
  var api={
    dark:!!boot.dark,
    theme:boot.dark?'dark':'light',
    state:boot.state===undefined?null:boot.state,
    save:function(value){
      if(value!==undefined)api.state=value;
      clearTimeout(saveTimer);
      saveTimer=setTimeout(function(){
        var json;
        try{json=JSON.stringify(api.state)}catch(e){post({type:'error',message:'clanker.save: the state is not JSON'});return}
        post({type:'save',json:json===undefined?'null':json});
      },120);
    },
    send:function(text){post({type:'send',text:text==null?'':String(text)})},
    copy:function(text){post({type:'copy',text:text==null?'':String(text)})},
    haptic:function(kind){post({type:'haptic',kind:String(kind||'light')})},
    open:function(url){post({type:'open',url:String(url)})},
    renderMath:function(el){
      return loadMath().then(function(){
        window.renderMathInElement(el||document.getElementById('root'),{throwOnError:false,delimiters:[
          {left:'$$',right:'$$',display:true},{left:'\\\\[',right:'\\\\]',display:true},{left:'\\\\(',right:'\\\\)',display:false}]});
        measure();
      }).catch(function(e){post({type:'error',message:e.message})});
    },
    resize:measure
  };
  window.clanker=api;
  // What the user types, ticks and picks in the page's own fields is kept whether or not the widget
  // saves it, and put back when the page is made again: after scrolling away, restarting the app, or
  // on another device. A field is only filled while it holds its default, and only before the user
  // has touched the new page, so what the widget restores or resets itself wins.
  var fields=boot.fields&&typeof boot.fields==='object'?boot.fields:{},used=false,fieldTimer=null,fills={};
  var sentFields=JSON.stringify(fields);
  function textOf(el){return (el&&el.textContent||'').replace(/\\s+/g,' ').trim().slice(0,80)}
  // What comes before a field (its question, usually) tells apart fields that look the same.
  function context(el,root){
    var own=el.labels&&el.labels[0]?textOf(el.labels[0]):'';
    for(var n=el;n&&n!==root;n=n.parentNode){
      for(var s=n.previousSibling;s;s=s.previousSibling){var t=textOf(s);if(t)return own+'>'+t}
    }
    return own;
  }
  function listFields(){
    var root=document.getElementById('root');
    if(!root||!root.querySelectorAll)return [];
    var out=[],seen={},all=root.querySelectorAll('input,textarea,select');
    for(var i=0;i<all.length&&i<500;i++){
      var el=all[i],type=el.type||'';
      if(/^(password|file|button|submit|reset|image|hidden)$/.test(type))continue;
      var key=[el.tagName,type,el.id||el.name||'',type==='radio'||type==='checkbox'?el.getAttribute('value')||'':'',
        el.getAttribute('aria-label')||el.getAttribute('placeholder')||'',context(el,root)].join('|');
      seen[key]=(seen[key]||0)+1;
      out.push([key+'#'+seen[key],el]);
    }
    return out;
  }
  function atDefault(el){
    if(el.type==='checkbox'||el.type==='radio')return el.checked===el.defaultChecked;
    if(el.tagName==='SELECT'){
      var o=Array.prototype.slice.call(el.options);
      if(o.some(function(x){return x.defaultSelected}))return o.every(function(x){return x.selected===x.defaultSelected});
      return el.multiple?!o.some(function(x){return x.selected}):el.selectedIndex<=0;
    }
    if(el.type==='range'&&!el.hasAttribute('value')){
      var min=el.min===''?0:Number(el.min),max=el.max===''?100:Number(el.max);
      return Number(el.value)===(min+max)/2;
    }
    return el.value===el.defaultValue;
  }
  function collect(){
    fieldTimer=null;
    listFields().forEach(function(f){
      var key=f[0],el=f[1];
      if(atDefault(el))delete fields[key];
      else if(el.type==='checkbox'||el.type==='radio')fields[key]=el.checked;
      else if(el.tagName==='SELECT'&&el.multiple)fields[key]=Array.prototype.filter.call(el.options,function(x){return x.selected}).map(function(x){return x.value});
      else fields[key]=el.value;
    });
    var json=JSON.stringify(fields);
    if(json!==sentFields){sentFields=json;post({type:'fields',json:json})}
  }
  function queueFields(){if(used){clearTimeout(fieldTimer);fieldTimer=setTimeout(collect,150)}}
  function fill(){
    if(used)return;
    listFields().forEach(function(f){
      var key=f[0],el=f[1],v=fields[key];
      // A few times at most: a widget that draws itself again on change mustn't loop.
      if(v===undefined||!atDefault(el)||(fills[key]||0)>2)return;
      if(el.type==='checkbox'||el.type==='radio'){if(el.checked===!!v)return;el.checked=!!v}
      else if(el.tagName==='SELECT'&&el.multiple)Array.prototype.forEach.call(el.options,function(x){x.selected=v.indexOf(x.value)>=0});
      else el.value=v;
      fills[key]=(fills[key]||0)+1;
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    });
  }
  window.addEventListener('error',function(e){
    if(e.message)post({type:'error',message:String(e.message)+(e.lineno?' (line '+e.lineno+')':'')});
  });
  window.addEventListener('unhandledrejection',function(e){
    var r=e.reason;post({type:'error',message:'Unhandled: '+(r&&r.message||String(r))});
  });
  // Links open in the browser, not in the card. On the desktop its WebView has already handed the
  // link to the app (and prevented the click), so it isn't opened twice.
  document.addEventListener('click',function(e){
    if(e.defaultPrevented)return;
    var a=e.target&&e.target.closest&&e.target.closest('a[href]');
    if(!a)return;
    var href=a.getAttribute('href');
    if(!href||href.charAt(0)==='#')return;
    e.preventDefault();
    api.open(a.href);
  },true);
  // Sliders and things dragged by finger. The app decides who owns a touch as the finger lands,
  // before the chat or the drawer can take it, so the page tells it ahead of time where its drag
  // zones are (sliders, data-drag, touch-action:none) and where things scroll sideways. A touch
  // in a drag zone then comes to the page through clanker.__touch rather than as a real touch.
  var zoneKey='',zoneTimer=null,drag=null,THUMB=26;
  function rectOf(el){
    var r=el.getBoundingClientRect();
    return r.width>0&&r.height>0?[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)]:null;
  }
  function zones(){
    zoneTimer=null;
    var root=document.getElementById('root');
    if(!root)return;
    var all=root.getElementsByTagName('*'),drags=[],sides=[];
    for(var i=0;i<all.length&&i<4000&&drags.length+sides.length<200;i++){
      var el=all[i],cs=getComputedStyle(el),ta=cs.touchAction,r;
      if(el.matches('input[type=range],[data-drag]')||ta==='none'||ta==='pinch-zoom'){if((r=rectOf(el)))drags.push(r)}
      else if(ta==='pan-y'||(el.scrollWidth>el.clientWidth+1&&(cs.overflowX==='auto'||cs.overflowX==='scroll'))){if((r=rectOf(el)))sides.push(r)}
    }
    var key=JSON.stringify([drags,sides]);
    if(key!==zoneKey){zoneKey=key;post({type:'zones',drag:drags,side:sides})}
  }
  function queueZones(){if(!zoneTimer)zoneTimer=setTimeout(zones,80)}
  // Synthetic pointers have no real pointer to capture.
  ['setPointerCapture','releasePointerCapture'].forEach(function(n){
    var f=Element.prototype[n];
    if(f)Element.prototype[n]=function(id){try{return f.call(this,id)}catch(e){}};
  });
  function fire(kind,x,y){
    var t=drag.target,live=kind==='down'||kind==='move';
    var touch=new Touch({identifier:1,target:t,clientX:x,clientY:y,pageX:x+window.scrollX,pageY:y+window.scrollY,screenX:x,screenY:y,radiusX:10,radiusY:10,force:live?1:0});
    t.dispatchEvent(new PointerEvent('pointer'+(kind==='down'?'down':kind==='move'?'move':kind==='up'?'up':'cancel'),
      {bubbles:true,cancelable:true,composed:true,view:window,pointerId:1,pointerType:'touch',isPrimary:true,clientX:x,clientY:y,
       button:kind==='move'?-1:0,buttons:live?1:0,width:20,height:20,pressure:live?0.5:0}));
    t.dispatchEvent(new TouchEvent('touch'+(kind==='down'?'start':kind==='move'?'move':kind==='up'?'end':'cancel'),
      {bubbles:true,cancelable:true,composed:true,view:window,touches:live?[touch]:[],targetTouches:live?[touch]:[],changedTouches:[touch]}));
  }
  function rangeInfo(el){
    var min=el.min===''?0:Number(el.min),max=el.max===''?100:Number(el.max),r=el.getBoundingClientRect();
    return {min:min,max:max,r:r,span:Math.max(1,r.width-THUMB)};
  }
  function setRange(x){
    var el=drag.range,k=rangeInfo(el);
    var f=Math.min(1,Math.max(0,(x+drag.grip-k.r.left-THUMB/2)/k.span));
    var before=el.value;
    el.value=String(k.min+f*(k.max-k.min));
    if(el.value!==before)el.dispatchEvent(new Event('input',{bubbles:true}));
  }
  api.__touch=function(phase,x,y){
    used=true;
    if(phase==='start'){
      var el=document.elementFromPoint(x,y);
      if(!el){drag=null;return}
      var range=el.closest('input[type=range]');
      if(range&&range.disabled)range=null;
      drag={target:el,range:range,x:x,y:y,moved:false,grip:0,from:range?range.value:null};
      if(range){
        // Held by the thumb, it moves with the finger; elsewhere on the track it jumps there.
        var k=rangeInfo(range),f=k.max>k.min?(Number(range.value)-k.min)/(k.max-k.min):0;
        var thumb=k.r.left+THUMB/2+f*k.span;
        if(Math.abs(x-thumb)<=THUMB/2+6)drag.grip=thumb-x;
        setRange(x);
      }else fire('down',x,y);
      return;
    }
    if(!drag)return;
    if(Math.abs(x-drag.x)+Math.abs(y-drag.y)>10)drag.moved=true;
    if(drag.range){
      if(phase!=='cancel')setRange(x);
      if(phase!=='move'&&drag.range.value!==drag.from)drag.range.dispatchEvent(new Event('change',{bubbles:true}));
    }else if(phase==='move')fire('move',x,y);
    else{
      fire(phase==='end'?'up':'cancel',x,y);
      // A tap still clicks (and focuses a field) as a real one would.
      if(phase==='end'&&!drag.moved){
        var c=drag.target;
        if(/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(c.tagName)&&c.focus)c.focus();
        c.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:window,detail:1,clientX:x,clientY:y}));
      }
    }
    if(phase!=='move'){drag=null;queueZones()}
  };
  document.addEventListener('scroll',queueZones,true);
  document.addEventListener('transitionend',queueZones,true);
  document.addEventListener('animationend',queueZones,true);
  document.addEventListener('DOMContentLoaded',function(){
    var r=document.getElementById('root');
    if(window.ResizeObserver)new ResizeObserver(function(){measure();queueZones()}).observe(r);
    new MutationObserver(queueZones).observe(r,{subtree:true,childList:true,attributes:true,characterData:true});
    // After the widget's own DOMContentLoaded handlers have drawn it, and as it draws more.
    setTimeout(function(){fill();new MutationObserver(function(){setTimeout(fill,0)}).observe(r,{subtree:true,childList:true})},0);
    measure();
    queueZones();
    if(boot.math)api.renderMath();
  });
  window.addEventListener('load',function(){measure();queueZones()});
  ['pointerdown','keydown','touchstart'].forEach(function(n){document.addEventListener(n,function(){used=true},true)});
  ['input','change','click'].forEach(function(n){document.addEventListener(n,queueFields,true)});
})();
`;

const cssVars = (p: Palette) => Object.entries(p).map(([k, v]) => `--${k}:${v}`).join(';');

/** JSON that can sit inside a <script>: "<" escaped so the text can't close it. */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * The widget's head and body. Models sometimes write a whole document; its head (styles, script
 * tags) then goes after the base styles and its body into the root.
 */
export function splitWidget(source: string): { head: string; body: string } {
  if (!/<html[\s>]|<body[\s>]/i.test(source)) return { head: '', body: source };
  const head = source.match(/<head[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const body = source.match(/<body[^>]*>([\s\S]*?)(<\/body>|$)/i)?.[1] ?? source.replace(/<head[^>]*>[\s\S]*?<\/head>/i, '');
  // A <title> or charset/viewport meta would fight the page's own.
  const cleanHead = head.replace(/<title[^>]*>[\s\S]*?<\/title>/gi, '').replace(/<meta[^>]*(charset|viewport)[^>]*>/gi, '');
  return { head: cleanHead, body: body.replace(/<\/?(html|!doctype)[^>]*>/gi, '') };
}

/** The whole page for a widget's source, in the app's theme, starting from its saved state. */
export function widgetPage(source: string, opts: { dark: boolean; state: string | null; fields?: string | null }) {
  const { head, body } = splitWidget(source);
  const parse = (json: string | null | undefined): unknown => {
    try {
      return json ? JSON.parse(json) : null;
    } catch {
      return null;
    }
  };
  const boot = { dark: opts.dark, state: parse(opts.state), fields: parse(opts.fields), math: HAS_MATH.test(body) };
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>:root{${cssVars(opts.dark ? DARK : LIGHT)}}body{color-scheme:${opts.dark ? 'dark' : 'light'}}${BASE_CSS}</style>
<script>window.__clankerBoot=${scriptJson(boot)};${BRIDGE}</script>
${head}
</head><body><div id="root">${body}</div></body></html>`;
}

/** A rough label for a widget still streaming in: its first heading, if it has one yet. */
export function widgetTitle(source: string) {
  const m = source.match(/<(h[1-4]|title)[^>]*>([^<]{1,80})<\//i);
  return m?.[2].trim() || null;
}

/** How the model writes widgets, for the system prompt. */
export const WIDGET_GUIDE = [
  "- Widgets: a ```widget block holds an HTML fragment (markup, <style> and <script>) that runs live in your reply as an interactive card. Reach for one whenever seeing or doing beats reading and the fixed blocks can't show it: explorable explanations (a slider that moves a threshold or redraws a curve), custom diagrams and illustrations in inline SVG (architectures, layered stacks, before/after, how data is laid out), worked examples revealed step by step, calculators, comparisons, progress checklists, answer sheets, quizzes in any format, simulations and small games. Build it with care, like a polished app card:",
  "  - Mobile first: it's as wide as the reply column on a phone (about 360px). Stack rather than set things side by side unless they're small; no fixed widths over 340px, no vh units, position:fixed or page background. The card grows to fit its content.",
  '  - Themed for light and dark mode: use the CSS variables --text, --text-2, --text-3 (dimmer text), --surface, --surface-2, --surface-3, --border, --accent and the colours --blue, --green, --amber, --red, --purple, --teal, --pink, each with a soft tint for fills (--blue-bg, --green-bg, …). Never hard-code white or black. Buttons, inputs, textareas, selects, sliders, checkboxes, tables and code are already styled (button.primary is the main action), and there are helpers: .card (a rounded panel), .row, .stack, .grid, .chip, .muted, .good, .bad, .between (space-between row), .label (small dim caption), .big and .huge (headline numbers), .badge (+ .blue .green .amber .red .purple), .panel and .stat (tinted boxes), .progress with an <i> inside whose width is the fill (style="--c:var(--amber)" recolours it), .pills of button.pill (.on current, .done green, .warn amber, .bad red), label.option (a tappable row holding a radio or checkbox and its text; add .right or .wrong after marking), .ring (a score ring: style="--p:84.5;--c:var(--green)" with the text inside it), .tiles of .tile (small result boxes) and button.block (full width). In SVG give the <svg> a viewBox and colour shapes with style="fill:var(--blue-bg);stroke:var(--blue)".',
  "  - Touch: use <input type=\"range\"> for sliders. For anything else dragged by finger (a point on an SVG plot, a draggable card), use pointer events and give the element style=\"touch-action:none\", so the drag stays in the widget instead of scrolling the chat. Keep tap targets at least 36px.",
  "  - Math: TeX between \\( \\) or $$ $$ is typeset with KaTeX; after adding math to the page from script, call clanker.renderMath(element). Inside JavaScript strings, double every backslash (\"\\\\(\\\\hat y = 30 + 5x\\\\)\"), or the TeX loses them.",
  '  - Libraries (Chart.js, D3 and so on) load only from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com or esm.sh, and every other network request is blocked, so put the data in the widget. Plain SVG and JavaScript are often enough.',
  "  - window.clanker connects it to the chat: clanker.send(text) sends text to you as the user's next message when they tap a button (\"Submit for marking\" sending their answers with the questions, \"Explain this step\"), so you can mark or continue; clanker.save(value) keeps JSON state that comes back as clanker.state when the card reloads (it reloads whenever it scrolls away, and when the user's other device saves new state), so save progress such as ticked items, answers and settings and restore it on load; clanker.copy(text) copies; clanker.haptic('light' | 'success' | 'error') taps the phone; clanker.dark says whether dark mode is on.",
  "  - No alert(), prompt() or submitting forms; links open in the browser. Don't repeat the widget's content in your text: a sentence before it is enough. For a plain chart, the ```chart block is simpler.",
  '- Quizzes, tests and mock exams are always widgets, designed for the request: there is no fixed format. Choose the shape that suits the request: a short practice quiz that marks each answer the moment it is chosen and explains it (.option.right / .wrong, the explanation revealed underneath), a one-question-at-a-time drill, a paged exam paper with sections, marks per question, structured parts (a), (b)… with a shared stem or data in a .panel, calculations with workings, code to trace, or whatever else the subject and the user ask for. Keep the questions in a JS array and render from it rather than writing markup for each, save the answers and the current page with clanker.save on every change, and restore them from clanker.state.',
  '  - For a paper or anything longer than a handful of questions, build it like an exam app inside one .card: a header with the progress (answered/total as .big, the percentage, a .progress bar); .pills to jump between pages or sections, with answered ones .done and the current one .on; the current page\'s questions under a section title with its marks as a .badge (radio label.option rows for choices, a textarea with a placeholder like "Enter your answer and workings here…" for written parts, [n marks] beside each part); a footer .between with Previous, "N of M" and Next (button.primary). Finish on a Review page: answered counts per section in .stat boxes, an "N unanswered" .badge.amber, a .pills grid of every question and part (answered .done) that jumps back to it, then button.primary.block "Submit for marking" and button.block "Copy my answers". A paper for marking shows no answers or explanations before it is submitted; you may keep a marking key for yourself in a JS comment.',
  '  - Submit sends you one message: a line asking you to mark the paper (its title, the total marks, partial marks for structured answers, model solutions and topics to revise), then every answer keyed by question number ("A1: C", "B4a: …"), with "(no answer)" for blanks. Don\'t repeat the questions: they\'re in your widget. It must stay under 16,000 characters.',
  '- When the user sends answers to mark, mark them strictly and fairly, with partial credit where earned. Open your reply with a results widget: the score as .huge "x / total" beside a .ring of the percentage, a verdict .badge, one row per section or question with its marks and a .progress coloured by score (green from 80%, amber from 50%, red below), and for multiple-choice a .tiles grid of each answer with ✓ or ✗. Then, in markdown, go through every lost mark: the user\'s answer, the correct answer or a model solution, and why, with a table of marks per part for structured questions. End with the topics to revise and how.',
].join('\n');
