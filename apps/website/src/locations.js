(function(root){
  // Extra-location pricing (owner decision 2026-12-19 17:16Z: $197 for every extra location, for now).
  // TIERS[i] is the standard monthly price of location i+1; the last entry repeats for every location after.
  // Founder 50 pricing is for the first location only ($199.20 a month, $1,494 a year); extra locations
  // cost the same for every school.
  // Yearly keeps the first location's standard yearly ratio: monthly x 12 x 2097/2988, in whole dollars.
  var TIERS=[249,197], MAX=50, FOUNDER_FIRST={month:19920,year:149400};
  function count(n){n=Math.floor(Number(n));if(!isFinite(n))n=1;return Math.min(MAX,Math.max(1,n));}
  function at(i){return TIERS[Math.min(i,TIERS.length-1)];}
  function location(i){
    var m=at(i),year=Math.round(m*12*2097/2988)*100; // money in cents
    return {month:m*100,year:year,founderMonth:i===0?FOUNDER_FIRST.month:m*100,founderYear:i===0?FOUNDER_FIRST.year:year};
  }
  function quote(n){
    var k=count(n),t={locations:k,month:0,year:0,founderMonth:0,founderYear:0};
    for(var i=0;i<k;i++){var p=location(i);t.month+=p.month;t.year+=p.year;t.founderMonth+=p.founderMonth;t.founderYear+=p.founderYear;}
    return t;
  }
  var api={TIERS:TIERS,MAX:MAX,FOUNDER_FIRST:FOUNDER_FIRST,count:count,location:location,quote:quote};
  root.HONLocations=api;
  if(typeof document==="undefined")return;

  var box=document.querySelector("[data-loc-calc]");
  if(!box)return;
  // dollar amounts read the same in every language, like the price table ("$577", not "US$577")
  var whole=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0});
  var cents=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:2});
  function money(c){return c%100?cents.format(c/100):whole.format(c/100);}
  var input=box.querySelector("input[data-loc]");
  function out(name,text){var el=box.querySelector('[data-loc-out="'+name+'"]');if(el)el.textContent=text;}
  function draw(){
    var q=quote(input.value===""?1:input.valueAsNumber);
    out("month",money(q.month));out("year",money(q.year));
    out("founder-month",money(q.founderMonth));out("founder-year",money(q.founderYear));
  }
  input.addEventListener("input",draw);
  input.addEventListener("change",function(){input.value=String(count(input.value===""?1:input.valueAsNumber));draw();});
  draw();
})(typeof window!=="undefined"?window:globalThis);
