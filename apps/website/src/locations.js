(function(root){
  // Extra-location pricing (owner decision 2026-12-19). One place for the per-location monthly list price:
  // TIERS[i] is the standard monthly price of location i+1; the last entry repeats for every location after.
  // Founder 50 pays 20% less each month, like the first location ($199.20 vs $249).
  // Yearly keeps the first location's yearly ratios: standard = monthly x 12 x 2097/2988 (whole dollars),
  // Founder = standard monthly x 6 ($1,494 = $249 x 6).
  var TIERS=[249,179,149], MAX=50;
  function count(n){n=Math.floor(Number(n));if(!isFinite(n))n=1;return Math.min(MAX,Math.max(1,n));}
  function at(i){return TIERS[Math.min(i,TIERS.length-1)];}
  function location(i){
    var m=at(i);
    // money in cents, so the founder 20% never drifts
    return {month:m*100,year:Math.round(m*12*2097/2988)*100,founderMonth:m*80,founderYear:m*6*100};
  }
  function quote(n){
    var k=count(n),t={locations:k,month:0,year:0,founderMonth:0,founderYear:0};
    for(var i=0;i<k;i++){var p=location(i);t.month+=p.month;t.year+=p.year;t.founderMonth+=p.founderMonth;t.founderYear+=p.founderYear;}
    return t;
  }
  var api={TIERS:TIERS,MAX:MAX,count:count,location:location,quote:quote};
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
