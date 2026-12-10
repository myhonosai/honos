(function(root){
  // Student-growth calculator (marketing plan, free tool). Runs only in the browser: nothing typed is sent or stored.
  // Same month-by-month model as the "Real growth vs. HON OS" estimate on this page:
  //   students next month = students x (1 - leaving) + trials x show-up x joining
  // "With HON OS" uses the page's printed assumptions: show-up +10 points (at most 100%) and leaving x 2.9/3.7; joining stays.
  var MONTHS=12, SHOW_LIFT=10, LEAVE_FACTOR=2.9/3.7;
  var LIMITS={students:[0,5000],trials:[0,500],show:[0,100],join:[0,100],leave:[0,30],tuition:[0,1000]};
  function clamp(v,lim){v=Number(v);if(!isFinite(v))v=0;return Math.min(lim[1],Math.max(lim[0],v));}
  function clean(input){var o={};for(var k in LIMITS)o[k]=clamp(input&&input[k],LIMITS[k]);return o;}
  function run(students,trials,show,join,leave){
    var path=[],s=students,joins=trials*(show/100)*(join/100);
    for(var m=0;m<MONTHS;m++){s=s*(1-leave/100)+joins;path.push(s);}
    return {path:path,end:s,joins:joins};
  }
  function project(input){
    var i=clean(input);
    var now=run(i.students,i.trials,i.show,i.join,i.leave);
    var hon=run(i.students,i.trials,Math.min(100,i.show+SHOW_LIFT),i.join,i.leave*LEAVE_FACTOR);
    var extra=Math.round(hon.end)-Math.round(now.end);
    return {input:i,now:now,hon:hon,extra:extra,extraTuition:extra*i.tuition};
  }
  var api={project:project,MONTHS:MONTHS,SHOW_LIFT:SHOW_LIFT,LEAVE_FACTOR:LEAVE_FACTOR,LIMITS:LIMITS};
  root.HONCalc=api;
  if(typeof document==="undefined")return;

  var form=document.querySelector("[data-calc]");
  if(!form)return;
  var lang=document.documentElement.lang||"en";
  var num=new Intl.NumberFormat(lang,{maximumFractionDigits:0}),one=new Intl.NumberFormat(lang,{maximumFractionDigits:1});
  var money=new Intl.NumberFormat(lang,{style:"currency",currency:"USD",maximumFractionDigits:0});
  function out(name,text){var el=form.querySelector('[data-out="'+name+'"]');if(el)el.textContent=text;}
  function read(){var v={};form.querySelectorAll("input[data-in]").forEach(function(el){v[el.getAttribute("data-in")]=el.value===""?0:el.valueAsNumber;});return v;}
  function draw(){
    var r=project(read());
    out("now",num.format(Math.round(r.now.end)));
    out("hon",num.format(Math.round(r.hon.end)));
    out("extra",(r.extra>0?"+":"")+num.format(r.extra));
    out("tuition",(r.extraTuition>0?"+":"")+money.format(r.extraTuition));
    out("joins-now",one.format(r.now.joins));
    out("joins-hon",one.format(r.hon.joins));
    var bars=form.querySelectorAll("[data-bar]"),top=1;
    r.now.path.concat(r.hon.path).forEach(function(v){if(v>top)top=v;});
    bars.forEach(function(b){
      var m=Number(b.getAttribute("data-bar")),series=b.getAttribute("data-series")==="hon"?r.hon:r.now;
      b.style.setProperty("--h",(series.path[m]/top*100).toFixed(1)+"%");
    });
  }
  form.addEventListener("input",draw);
  // On leaving a box, show the value actually used (out-of-range numbers are kept inside the limits).
  form.addEventListener("change",function(e){
    var el=e.target,name=el&&el.getAttribute&&el.getAttribute("data-in");
    if(!name||!LIMITS[name])return;
    var v=clamp(el.value===""?0:el.valueAsNumber,LIMITS[name]);
    if(String(v)!==el.value)el.value=String(v);
    draw();
  });
  draw();
})(typeof window!=="undefined"?window:globalThis);
