(function(root){
  "use strict";
  // Live demo (/live-demo/, /ko/live-demo/, /es/live-demo/). Two demos on made-up data, nothing saved or sent:
  // - School app: drawn here to look and work like the real HON OS school app (top menu, dashboard with HON and the
  //   AI team, Ask HON, calendar, attendance, contact list, lead pipeline). Everything lives in this page's memory.
  //   No AI model is called: Ask HON's answers are fixed rules over the sample data below.
  // - Parent app: the real HON Family app, built for the web on its own made-up sample family
  //   (apps/parent-mobile, npm run export:website-demo). It is loaded only when its tab opens.
  // Words shown to visitors go through t(); Korean and Spanish are in live-demo-text.js (HONDemoText).

  var SCHOOL="Sample Martial Arts";
  var STAGES=["New lead","Contacted","Trial booked","Trial done"];
  var OUTCOMES=["Won","Lost"];
  var NOTE_MAX=280, NOT_SEEN_DAYS=14;

  // People are made up: 555-01xx phone numbers and example.com emails only. Mia and Leo Sample (parent Sam Sample)
  // are the same family the parent app shows. [name, program, belt, stripes, status, days since last class, guardian, age, months left]
  var STUDENTS=[
    ["Mia Sample","Little Dragons","Yellow",2,"active",1,"Sam Sample",6,5],
    ["Leo Sample","Junior Warriors","Orange",1,"active",2,"Sam Sample",9,5],
    ["Ava Thompson","Kids Karate","Yellow",2,"active",1,"Rachel Thompson",8,7],
    ["Noah Patel","Kids Karate","Orange",1,"active",3,"Priya Patel",10,2],
    ["Liam Chen","Junior Warriors","Green",0,"past_due",4,"Grace Chen",12,1],
    ["Sofia Martinez","Adult Karate","Blue",3,"active",16,"",34,9],
    ["Ethan Brooks","Kids Karate","White",1,"active",21,"Megan Brooks",7,3],
    ["Olivia Kim","Adult Karate","Brown",2,"active",0,"",41,11],
    ["Lucas Nguyen","Junior Warriors","Purple",1,"past_due",18,"Anh Nguyen",13,1],
    ["Emma Johnson","Little Dragons","White",3,"active",5,"Tyler Johnson",5,6]
  ];
  // [name, program, stage, source, guardian, days since it came in]
  var LEADS=[
    ["Zoe Walker","Kids Karate","New lead","Website form","Chris Walker",0],
    ["Daniel Ortiz","Adult Karate","New lead","Instagram ad","",1],
    ["Grace Hall","Little Dragons","Contacted","Walk-in","Owen Hall",2],
    ["Harper Davis","Little Dragons","Trial booked","Referral from a student's family","Morgan Davis",3],
    ["Jack Wilson","Adult Karate","Trial booked","Google search","",4],
    ["Lily Moore","Kids Karate","Trial done","Walk-in","Sam Moore",6],
    ["Henry Clark","Junior Warriors","Trial done","Facebook ad","Jordan Clark",8],
    ["Owen Price","Kids Karate","Won","Website form","Nora Price",12],
    ["Ruby Scott","Adult Karate","Lost","Instagram ad","",15]
  ];
  var BELT_COLORS={White:"#e8ecf4",Yellow:"#f5c542",Orange:"#f08a3c",Green:"#3cbf6a",Blue:"#3d8bff",Purple:"#9a6bff",Brown:"#9a6b46"};
  var PRICES={"Little Dragons":129,"Junior Warriors":159,"Kids Karate":159,"Adult Karate":169};
  // [class, hour, minute, minutes long, instructor, room]
  var WEEKDAY_CLASSES=[["Kids Karate",16,30,45,"Sensei Ray","Main mat"],["Little Dragons",17,30,30,"Coach Dana","Main mat"],["Junior Warriors",18,15,45,"Sensei Ray","Studio B"],["Adult Karate",19,15,60,"Sensei Kim","Main mat"]];
  var SATURDAY_CLASSES=[["Little Dragons",9,0,30,"Coach Dana","Main mat"],["Kids Karate",10,0,45,"Sensei Ray","Main mat"],["Family Open Mat",11,0,60,"Sensei Kim","Main mat"]];
  var SUNDAY_CLASSES=[["Family Open Mat",10,0,60,"Sensei Kim","Main mat"]];
  // Data words shown through t(c.program) and the like, so the translation test can check them too.
  var VOCAB=["Little Dragons","Junior Warriors","Kids Karate","Adult Karate","Family Open Mat","White","Yellow","Orange","Green","Blue","Purple","Brown",
    "Website form","Instagram ad","Referral from a student's family","Google search","Walk-in","Facebook ad",
    "Coach Dana","Sensei Ray","Sensei Kim","Main mat","Studio B",SCHOOL].concat(OUTCOMES);

  var TEXT=root.HONDemoText||{};
  function translate(lang,s,v){
    var d=(TEXT[lang]&&TEXT[lang][s])||s;
    return v?d.replace(/\{(\w+)\}/g,function(m,k){return k in v?String(v[k]):m;}):d;
  }
  function langOf(s){return s&&s.lang||"en";}

  function phone(n){return "(805) 555-01"+(n<10?"0":"")+n;}
  function emailFor(name){return name.toLowerCase().replace(/[^a-z]+/g,".")+"@example.com";}
  function addDays(d,n){var x=new Date(d.getFullYear(),d.getMonth(),d.getDate());x.setDate(x.getDate()+n);return x;}
  function clock(lang,h,m){return new Date(2026,0,1,h,m).toLocaleTimeString(lang,{hour:"numeric",minute:"2-digit"});}
  function money(lang,n){return new Intl.NumberFormat(lang,{style:"currency",currency:"USD",maximumFractionDigits:0}).format(n);}
  function shortDate(d,lang){return d.toLocaleDateString(lang,{month:"short",day:"numeric",year:"numeric"});}
  function dayLabel(d,today,lang){
    var diff=Math.round((addDays(d,0)-addDays(today,0))/864e5);
    if(diff===0)return translate(lang,"Today");if(diff===1)return translate(lang,"Tomorrow");
    return d.toLocaleDateString(lang,{weekday:"short",month:"short",day:"numeric"});
  }
  function classesFor(day){var w=day.getDay();return w===0?SUNDAY_CLASSES:w===6?SATURDAY_CLASSES:WEEKDAY_CLASSES;}

  function createState(today,lang){
    today=today?new Date(today.getTime()):new Date();
    lang=TEXT[lang]?lang:"en";
    var t=function(s,v){return translate(lang,s,v);};
    var contacts=[],n=1;
    STUDENTS.forEach(function(r,i){
      var ends=new Date(today.getFullYear(),today.getMonth()+r[8],today.getDate());
      contacts.push({id:"c"+(i+1),kind:"student",name:r[0],program:r[1],belt:r[2],stripes:r[3],status:r[4],seen:r[5],guardian:r[6],age:r[7],ends:ends,
        phone:phone(n),email:emailFor(r[6]||r[0]),price:PRICES[r[1]],due:r[4]==="past_due"?PRICES[r[1]]:0,stage:null,notes:[]});n++;
    });
    LEADS.forEach(function(r,i){
      contacts.push({id:"l"+(i+1),kind:"lead",name:r[0],program:r[1],belt:null,stripes:0,status:"lead",seen:null,guardian:r[4],
        phone:phone(n),email:emailFor(r[4]||r[0]),price:0,due:0,stage:r[2],source:r[3],added:addDays(today,-r[5]),followUp:addDays(today,r[5]<3?1:2),notes:[]});n++;
    });
    contacts[2].notes.push({text:t("Wants to join the spring belt test."),when:t("Last week")});
    var classes=[];
    for(var d=0;d<7;d++){
      var day=addDays(today,d);
      classesFor(day).forEach(function(c,j){
        var roster=contacts.filter(function(p){return p.kind==="student"&&(p.program===c[0]||(c[0]==="Family Open Mat"&&p.seen<7));}).map(function(p){return p.id;});
        classes.push({id:"k"+d+"-"+j,dayIndex:d,date:day,label:dayLabel(day,today,lang),name:c[0],hour:c[1],time:clock(lang,c[1],c[2]),minutes:c[3],instructor:c[4],room:c[5],roster:roster,capacity:c[0]==="Little Dragons"?12:20});
      });
    }
    return {lang:lang,today:today,school:SCHOOL,contacts:contacts,classes:classes,checkins:{}};
  }

  function find(s,id){for(var i=0;i<s.contacts.length;i++)if(s.contacts[i].id===id)return s.contacts[i];return null;}
  function findClass(s,id){for(var i=0;i<s.classes.length;i++)if(s.classes[i].id===id)return s.classes[i];return null;}
  function students(s){return s.contacts.filter(function(c){return c.kind==="student";});}
  function leads(s){return s.contacts.filter(function(c){return c.kind==="lead";});}
  function todayClasses(s){return s.classes.filter(function(c){return c.dayIndex===0;});}
  function notSeen(s){return students(s).filter(function(c){return c.seen>=NOT_SEEN_DAYS;}).sort(function(a,b){return b.seen-a.seen;});}
  function pastDue(s){return students(s).filter(function(c){return c.status==="past_due";});}
  function inStage(s,stage){return s.contacts.filter(function(c){return c.stage===stage;});}
  function openLeads(s){return leads(s).filter(function(c){return STAGES.indexOf(c.stage)>=0;});}
  function checkedInToday(s){return todayClasses(s).reduce(function(a,c){return a+checkedInCount(s,c.id);},0);}
  function counts(s){
    var won=inStage(s,"Won").length,lost=inStage(s,"Lost").length;
    return {active:students(s).filter(function(c){return c.status==="active"||c.status==="past_due";}).length,profiles:students(s).length,
      pastDue:pastDue(s).length,trials:inStage(s,"Trial booked").length,newLeads:inStage(s,"New lead").length,notSeen:notSeen(s).length,
      classesToday:todayClasses(s).length,checkins:checkedInToday(s),open:openLeads(s).length,won:won,lost:lost,winRate:won+lost?Math.round(won*100/(won+lost)):0};
  }
  function isCheckedIn(s,classId,personId){return !!(s.checkins[classId]&&s.checkins[classId][personId]);}
  function checkIn(s,classId,personId){
    var c=findClass(s,classId);if(!c||c.roster.indexOf(personId)<0)return false;
    var map=s.checkins[classId]||(s.checkins[classId]={});
    if(map[personId]){delete map[personId];return false;}
    map[personId]=true;var p=find(s,personId);if(p)p.seen=0;return true;
  }
  function checkedInCount(s,classId){var m=s.checkins[classId]||{};return Object.keys(m).length;}
  // Moves a lead to a stage, Won or Lost. With no stage it moves one step along (after Trial done comes Won).
  function moveLead(s,id,stage){
    var c=find(s,id);if(!c||c.kind!=="lead")return null;
    if(stage===undefined){var i=STAGES.indexOf(c.stage);if(i<0)return c.stage;stage=i<STAGES.length-1?STAGES[i+1]:"Won";}
    if(STAGES.indexOf(stage)<0&&OUTCOMES.indexOf(stage)<0)return null;
    c.stage=stage;return stage;
  }
  function addNote(s,id,text){
    var c=find(s,id);text=String(text||"").replace(/\s+/g," ").trim().slice(0,NOTE_MAX);
    if(!c||!text)return null;var note={text:text,when:translate(langOf(s),"Just now")};c.notes.unshift(note);return note;
  }
  // Contact list filter chips, as in the real app.
  var FILTERS=[["all","All"],["students","Students"],["trial","Trial"],["prospects","Prospects"]];
  function contactType(c){return c.kind==="student"?"Student":c.stage==="Trial booked"||c.stage==="Trial done"?"Trial":c.stage==="Won"?"Student":c.stage==="Lost"?"Inactive":"Prospect";}
  function filterContacts(s,filter,query){
    var lang=langOf(s),q=String(query||"").toLowerCase().trim();
    return s.contacts.filter(function(c){
      var type=contactType(c);
      if(filter==="students"&&type!=="Student")return false;
      if(filter==="trial"&&type!=="Trial")return false;
      if(filter==="prospects"&&type!=="Prospect")return false;
      if(!q)return true;
      return [c.name,c.email,c.phone,c.program,translate(lang,c.program),c.belt||"",c.belt?translate(lang,c.belt):""].join(" ").toLowerCase().indexOf(q)>=0;
    }).sort(function(a,b){return a.name<b.name?-1:1;});
  }

  var SUGGESTIONS=["Who is past due?","Who hasn't been in for two weeks?","Which trials are booked this week?","What classes are on today?","Write a follow-up text","Show new leads"];
  // Words that pick an answer, in English, Korean and Spanish. The first rule that matches wins.
  var RULES=[
    ["pastDue",/past.?due|overdue|owe|late pay|unpaid|미납|연체|밀린|atrasad|vencid|debe|pago pendiente/],
    ["notSeen",/seen|absent|miss|haven|not been|two weeks|2 weeks|at.?risk|quit|안 ?나온|결석|2주|두 ?주|이탈|no ha venido|ausent|dos semanas|en riesgo|falta/],
    ["trials",/trial|체험|prueba/],
    ["today",/today|schedule|class|오늘|수업|시간표|hoy|clase|horario/],
    ["draft",/text|follow|message|write|draft|문자|메시지|작성|초안|후속|mensaje|texto|seguimiento|escrib|borrador/],
    ["leads",/lead|new|inquir|리드|신규|문의|prospect|nuev|interesad/],
    ["count",/how many|student|count|total|몇|학생|총|cu[aá]ntos|alumnos/]
  ];
  function ask(s,question){
    var lang=langOf(s),t=function(x,v){return translate(lang,x,v);};
    var q=String(question||"").toLowerCase(),rule=null;
    for(var r=0;r<RULES.length;r++)if(RULES[r][1].test(q)){rule=RULES[r][0];break;}
    if(rule==="pastDue"){
      var due=pastDue(s),sum=due.reduce(function(a,c){return a+c.due;},0);
      return {text:due.length?t("{n} families are past due, {sum} in all. I'd start with a friendly reminder text.",{n:due.length,sum:money(lang,sum)}):t("Nobody is past due right now."),
        items:due.map(function(c){return t("{name}, {program}, {amount} past due",{name:c.name,program:t(c.program),amount:money(lang,c.due)});})};
    }
    if(rule==="notSeen"){
      var gone=notSeen(s);
      return {text:gone.length?t("{n} students haven't trained in {days} days or more. A personal text this week usually brings them back.",{n:gone.length,days:NOT_SEEN_DAYS}):t("Everyone has been in during the last two weeks."),
        items:gone.map(function(c){return t("{name}, last in {days} days ago ({program})",{name:c.name,days:c.seen,program:t(c.program)});})};
    }
    if(rule==="trials"){
      var tr=inStage(s,"Trial booked");
      return {text:tr.length?t("{n} trials are booked. I can send each family a reminder the day before.",{n:tr.length}):t("No trials are booked yet."),
        items:tr.map(function(c){return c.name+", "+t(c.program)+" ("+t(c.source)+")";})};
    }
    if(rule==="today"){
      var k=todayClasses(s);
      return {text:t("You have {n} classes today.",{n:k.length}),
        items:k.map(function(c){return t("{time} {name} with {instructor}, {n} on the roster",{time:c.time,name:t(c.name),instructor:t(c.instructor),n:c.roster.length});})};
    }
    if(rule==="draft"){
      var who=notSeen(s)[0]||students(s)[0],first=who.name.split(" ")[0],next=s.classes.filter(function(c){return c.dayIndex>0&&c.roster.indexOf(who.id)>=0;})[0];
      var when=next?(next.dayIndex===1?t("tomorrow"):t("on {day}",{day:next.label})):"";
      var draft=(who.guardian?t("Hi {parent}, we've missed {child} on the mat!",{parent:who.guardian.split(" ")[0],child:first}):t("Hi {name}, we've missed you on the mat!",{name:first}))
        +(next?" "+t("The next {cls} class is {when} at {time}.",{cls:t(next.name),when:when,time:next.time}):"")+" "+t("Want us to save a spot?")+" - "+t(SCHOOL);
      return {text:t("Here's a draft for {name}. In HON OS your team reviews a draft before anything is sent, unless the owner turns on automatic sending.",{name:who.name}),items:[draft]};
    }
    if(rule==="leads"){
      var l=inStage(s,"New lead");
      return {text:l.length?t("{n} new leads are waiting for a first reply.",{n:l.length}):t("No new leads are waiting."),
        items:l.map(function(c){return c.name+", "+t(c.program)+" ("+t(c.source)+")";})};
    }
    if(rule==="count"){
      var n=counts(s);
      return {text:t("You have {active} active students, {trials} trials booked and {leads} new leads.",{active:n.active,trials:n.trials,leads:n.newLeads}),items:[]};
    }
    return {text:t("In this demo I can answer questions about the sample school. Try one of these:"),items:[],suggestions:SUGGESTIONS.map(function(x){return t(x);})};
  }

  // The AI team as the real dashboard shows it: four on each side of HON. [name, what they do, portrait]
  var TEAM_LEFT=[["Kai","Helps pick curriculum and lessons","kai"],["Chad","Drafts follow-ups for every lead","chad"],["Marcus","Campaigns and social posts","marcus"],["Alex","Whole-school answers and priorities","alex"]];
  var TEAM_RIGHT=[["Maya","Spots students who may leave","maya"],["Jordan","Schedule, attendance and absences","jordan"],["Claire","Explains your numbers","claire"],["Lena","Creative ideas and membership plans","lena"]];

  var api={createState:createState,todayClasses:todayClasses,notSeen:notSeen,pastDue:pastDue,counts:counts,isCheckedIn:isCheckedIn,checkIn:checkIn,
    checkedInCount:checkedInCount,moveLead:moveLead,addNote:addNote,filterContacts:filterContacts,contactType:contactType,openLeads:openLeads,
    ask:ask,translate:translate,STAGES:STAGES,OUTCOMES:OUTCOMES,SUGGESTIONS:SUGGESTIONS,VOCAB:VOCAB};
  root.HONDemo=api;
  if(typeof document==="undefined")return;

  // ---------- page ----------
  var host=document.querySelector("[data-live-demo]");
  if(!host)return;
  var LANG=TEXT[document.documentElement.lang]?document.documentElement.lang:"en";
  function t(s,v){return translate(LANG,s,v);}
  var state=createState(null,LANG);
  var ui={view:"dashboard",contact:null,classId:null,filter:"all",query:"",chat:[],mode:"modern"};

  function h(tag,attrs){
    var el=document.createElement(tag);
    if(attrs)for(var k in attrs){var v=attrs[k];if(v===null||v===undefined||v===false)continue;
      if(k==="text")el.textContent=v;else if(k==="on")for(var ev in v)el.addEventListener(ev,v[ev]);else el.setAttribute(k,v===true?"":v);}
    for(var i=2;i<arguments.length;i++){var c=arguments[i];if(c===null||c===undefined||c===false)continue;
      if(Array.isArray(c))c.forEach(function(x){if(x)el.appendChild(typeof x==="string"?document.createTextNode(x):x);});
      else el.appendChild(typeof c==="string"?document.createTextNode(c):c);}
    return el;
  }
  function clear(el){while(el.firstChild)el.removeChild(el.firstChild);}
  function initials(name){return name.split(" ").map(function(p){return p.charAt(0);}).join("").slice(0,2).toUpperCase();}
  function avatar(c){return h("span",{"class":"s-av","aria-hidden":"true",text:initials(c.name)});}
  function btn(label,on,cls,extra){var a={type:"button","class":cls||"s-btn",on:{click:on},text:label};if(extra)for(var k in extra)a[k]=extra[k];return h("button",a);}
  function beltText(c){return t("{belt} belt",{belt:t(c.belt)});}
  function portrait(key,alt){return h("img",{src:"/assets/ai-"+key+(key==="kai"?"-160":"-240")+".webp",alt:alt||"",width:"120",height:key==="kai"?"151":"120",loading:"lazy",decoding:"async"});}
  function mark(){var ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg"),use=document.createElementNS(ns,"use");svg.setAttribute("viewBox","0 0 32 32");svg.setAttribute("aria-hidden","true");use.setAttribute("href","#mark");svg.appendChild(use);return svg;}
  var announcer=host.querySelector("[data-demo-status]");
  function say(msg){if(announcer){announcer.textContent="";announcer.textContent=msg;}}

  // ----- School app shell: the real app's top menu and page bar -----
  // [view, menu label, section shown above the title, page title]
  var NAV=[["dashboard","Dashboard","Dashboard","Overview"],["hon","Ask HON","Ask HON","HON workspace"],["calendar","Calendar","Calendar","Calendar"],
    ["attendance","Attendance","Attendance","Attendance"],["contacts","Contact list","Contact list","People"],["pipeline","Lead pipeline","Lead pipeline","Leads"]];
  var schoolEl=host.querySelector("[data-demo-app=school]");
  function go(view,extra){ui.view=view;ui.contact=null;ui.classId=null;if(extra)for(var k in extra)ui[k]=extra[k];renderSchool();focusView();}
  function focusView(){var v=schoolEl.querySelector(".s-main");if(v)v.focus({preventScroll:true});}
  function renderSchool(){
    clear(schoolEl);
    var here=NAV.filter(function(n){return n[0]===ui.view;})[0];
    var top=h("div",{"class":"s-top"},// not <header>: the site styles every header as its fixed top bar
      h("span",{"class":"s-brand"},h("span",{"class":"s-mark"},mark()),h("strong",{text:"HON OS"})),
      h("nav",{"class":"s-nav","aria-label":t("School app menu")},NAV.map(function(n){
        return btn(t(n[1]),function(){go(n[0]);},"s-navlink",{"aria-current":ui.view===n[0]?"page":null,"data-nav":n[0]});
      })));
    var search=h("input",{type:"search","class":"s-search",placeholder:t("Search contacts, leads, pages…"),"aria-label":t("Search contacts"),autocomplete:"off",value:ui.view==="contacts"?ui.query:""});
    search.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();go("contacts",{query:search.value,filter:"all"});}});
    var views=h("div",{"class":"s-views",role:"group","aria-label":t("Platform view")},[["big","Big Button"],["modern","Modern"]].map(function(m){
      return btn(t(m[1]),function(){ui.mode=m[0];renderSchool();},"s-view",{"aria-pressed":String(ui.mode===m[0])});
    }));
    var bar=h("div",{"class":"s-bar"},
      h("div",{"class":"s-titles"},h("p",{"class":"s-eyebrow"},h("strong",{text:t(SCHOOL)}),h("span",{text:t(here[2])})),h("p",{"class":"s-page",text:t(here[3])})),
      views,search);
    var main=h("div",{"class":"s-main",tabindex:"-1","data-view":ui.view});
    ({dashboard:dashboard,hon:honView,calendar:calendarView,attendance:attendanceView,contacts:contactsView,pipeline:pipelineView})[ui.view](main);
    schoolEl.appendChild(h("div",{"class":"s-app","data-mode":ui.mode},top,bar,
      h("p",{"class":"s-demo",role:"note",text:t("Sample school: made-up people, and nothing you do is saved or sent.")}),main));
  }
  function card(title,sub){return h("section",{"class":"s-card"},title?h("h3",{text:title}):null,sub?h("p",{"class":"s-muted",text:sub}):null);}
  function more(label,view){return btn(label+" →",function(){go(view);},"s-more");}

  // ----- Dashboard -----
  function dashboard(v){
    var n=counts(state),hr=state.today.getHours();
    var team=function(list){return h("div",{"class":"s-team"},list.map(function(a){
      return h("div",{"class":"s-agent"},portrait(a[2]),h("strong",{text:a[0]}),h("small",{text:t(a[1])}));
    }));};
    v.appendChild(h("section",{"class":"s-card s-hello"},
      h("h2",{text:t(hr<12?"Good morning, {school}":hr<18?"Good afternoon, {school}":"Good evening, {school}",{school:t(SCHOOL)})}),
      h("p",{"class":"s-muted",text:t("Here is what your school records show right now.")}),
      h("p",{"class":"s-date",text:state.today.toLocaleDateString(LANG,{weekday:"long",month:"short",day:"numeric"})}),
      h("div",{"class":"s-command"},team(TEAM_LEFT),
        h("div",{"class":"s-hon"},h("img",{"class":"s-orb",src:"/assets/hon-core-240.webp",alt:"",width:"150",height:"150"}),h("strong",{"class":"s-honname",text:"HON"}),
          h("small",{text:t("Your AI command center")}),btn(t("Ask HON anything"),function(){go("hon");},"s-btn s-ask"),
          btn(t("Talk to the whole team"),function(){go("hon");},"s-link")),
        team(TEAM_RIGHT))));
    v.appendChild(h("section",{"class":"s-card s-help"},h("span",{"class":"s-helpmark","aria-hidden":"true"},mark()),h("strong",{text:t("How can I help you today?")}),
      h("div",{"class":"s-chips"},btn(t("Review new leads"),function(){go("pipeline");},"s-chip"),btn(t("Today's classes"),function(){go("calendar");},"s-chip"),
        btn(t("Check in a class"),function(){go("attendance");},"s-chip"),btn(t("Who is past due?"),function(){go("hon");sendHon(t("Who is past due?"));},"s-chip"))));
    var stats=[[n.active,"Active memberships","Current memberships in Active state","contacts"],[n.profiles,"Student profiles","All student profiles at this school","contacts"],
      [n.newLeads,"New leads","Waiting for a first reply","pipeline"],[n.trials,"Trials booked","Booked in the lead pipeline","pipeline"],
      [n.checkins,"Check-ins","Checked in today","attendance"],[n.pastDue,"Past due","Families with a late payment","hon"]];
    v.appendChild(h("div",{"class":"s-stats"},stats.map(function(x){
      var b=btn("",function(){go(x[3]);if(x[3]==="hon")sendHon(t("Who is past due?"));},"s-stat",{"aria-label":x[0]+" "+t(x[1])});
      b.appendChild(h("span",{text:t(x[1])}));b.appendChild(h("strong",{text:String(x[0])}));b.appendChild(h("small",{text:t(x[2])}));return b;
    })));
    var outcomes=card(t("Lead outcomes"),t("Current leads by status"));
    var max=Math.max(1,n.open,n.won,n.lost);
    outcomes.appendChild(h("ul",{"class":"s-bars"},[["Open",n.open],["Won",n.won],["Lost",n.lost]].map(function(r){
      return h("li",null,h("span",{text:t(r[0])}),h("span",{"class":"s-track"},h("i",{style:"width:"+Math.round(r[1]*100/max)+"%"})),h("b",{text:String(r[1])}));
    })));
    outcomes.appendChild(more(t("Open pipeline"),"pipeline"));
    var classes=card(t("Today's classes"));
    classes.appendChild(h("ul",{"class":"s-mini"},todayClasses(state).map(function(c){
      return h("li",null,h("span",{"class":"s-time",text:c.time}),h("span",null,h("strong",{text:t(c.name)}),h("small",{text:t(c.room)+" · "+t("Capacity {n}",{n:c.capacity})})));
    })));
    classes.appendChild(more(t("Open schedule"),"calendar"));
    var newest=card(t("Newest open leads"));
    newest.appendChild(h("ul",{"class":"s-mini"},openLeads(state).sort(function(a,b){return b.added-a.added;}).slice(0,5).map(function(c){
      return h("li",null,h("span",{"class":"s-time",text:c.added.toLocaleDateString(LANG,{month:"short",day:"numeric"})}),
        h("span",null,h("strong",{text:c.name}),h("small",{text:t("Follow-up {date}",{date:c.followUp.toLocaleDateString(LANG,{month:"short",day:"numeric"})})})));
    })));
    newest.appendChild(more(t("Open pipeline"),"pipeline"));
    v.appendChild(h("div",{"class":"s-three"},outcomes,classes,newest));
  }

  // ----- Ask HON -----
  function sendHon(q){q=String(q||"").trim().slice(0,200);if(!q)return;ui.chat.push({from:"you",text:q});var a=ask(state,q);ui.chat.push({from:"hon",text:a.text,items:a.items,suggestions:a.suggestions});
    if(ui.chat.length>40)ui.chat.splice(0,ui.chat.length-40);if(ui.view==="hon"){renderSchool();var i=schoolEl.querySelector(".s-ask-input");if(i)i.focus({preventScroll:true});var l=schoolEl.querySelector(".s-chat");if(l)l.scrollTop=l.scrollHeight;}}
  function honView(v){
    v.appendChild(h("div",{"class":"s-honhead"},h("img",{src:"/assets/hon-core-240.webp",alt:"",width:"64",height:"64"}),
      h("div",null,h("p",{"class":"s-kicker",text:t("HON OS · AI management team")}),h("h2",{text:"HON"}),h("p",{"class":"s-muted",text:t("Answers from this sample school's records.")}))));
    var box=card(t("Ask HON"),t("HON answers from your school's records and recommends next steps. It never acts on its own: anything important waits for a person to approve it."));
    box.appendChild(h("p",{"class":"s-flag",text:t("Demo: answers come from fixed rules over the sample school. No AI model is called.")}));
    var log=h("ol",{"class":"s-chat","aria-live":"polite"});
    if(!ui.chat.length)log.appendChild(h("li",{"class":"hon"},h("p",null,h("b",{text:"HON "}),t("Hi! Ask me about the sample school: who is past due, who hasn't been in, today's classes or trials."))));
    ui.chat.forEach(function(m){
      var li=h("li",{"class":m.from},h("p",null,h("b",{text:m.from==="you"?t("You")+" ":"HON "}),m.text));
      if(m.items&&m.items.length)li.appendChild(h("ul",null,m.items.map(function(i){return h("li",{text:i});})));
      if(m.suggestions&&m.suggestions.length)li.appendChild(h("div",{"class":"s-chips"},m.suggestions.map(function(sg){return btn(sg,function(){sendHon(sg);},"s-chip");})));
      log.appendChild(li);
    });
    box.appendChild(log);
    box.appendChild(h("div",{"class":"s-chips"},SUGGESTIONS.map(function(sg){return btn(t(sg),function(){sendHon(t(sg));},"s-chip");})));
    var input=h("input",{type:"text","class":"s-input s-ask-input",placeholder:t("Ask about leads, trials, memberships, attendance or what to do next"),"aria-label":t("Your question for HON"),maxlength:"200"});
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();sendHon(input.value);}});
    box.appendChild(h("label",{"class":"s-label",text:t("Message HON")}));
    box.appendChild(h("div",{"class":"s-send"},input,btn(t("Send"),function(){sendHon(input.value);},"s-btn")));
    v.appendChild(box);
    var team=card(t("AI team"),t("Seven specialists coordinated by HON, plus Kai for teaching. In HON OS each one drafts and suggests; a person approves."));
    team.appendChild(h("div",{"class":"s-roster"},TEAM_LEFT.concat(TEAM_RIGHT).map(function(a){
      return h("div",{"class":"s-member"},portrait(a[2]),h("span",null,h("strong",{text:a[0]}),h("small",{text:t(a[1])})));
    })));
    v.appendChild(team);
  }

  // ----- Calendar -----
  function calendarView(v){
    if(ui.classId)return rosterView(v,findClass(state,ui.classId),"calendar");
    var head=h("div",{"class":"s-head"},h("div",null,h("h2",{text:t("This week")}),h("p",{"class":"s-muted",text:t("Classes for the next seven days. Open a class to see its roster and check students in.")})));
    v.appendChild(head);
    var week=h("div",{"class":"s-week"});
    for(var d=0;d<7;d++){
      var k=state.classes.filter(function(c){return c.dayIndex===d;});
      var day=h("section",{"class":"s-day"+(d===0?" today":"")},h("h3",{text:dayLabel(addDays(state.today,d),state.today,LANG)}));
      k.forEach(function(c){
        var b=btn("",function(){ui.classId=c.id;renderSchool();focusView();},"s-event",{"aria-label":t("{name}, {day} at {time}",{name:t(c.name),day:c.label,time:c.time}),"data-program":c.name});
        b.appendChild(h("span",{"class":"s-time",text:c.time}));b.appendChild(h("strong",{text:t(c.name)}));b.appendChild(h("small",{text:t(c.room)+" · "+c.roster.length+"/"+c.capacity}));
        day.appendChild(b);
      });
      week.appendChild(day);
    }
    v.appendChild(week);
  }
  function rosterView(v,c,back){
    if(back)v.appendChild(btn("← "+t("Back to calendar"),function(){ui.classId=null;renderSchool();focusView();},"s-back"));
    var box=card(t(c.name),t("{day} at {time} with {instructor}",{day:c.label,time:c.time,instructor:t(c.instructor)})+" · "+t(c.room));
    var meter=h("p",{"class":"s-meter","aria-live":"polite"});
    function count(){meter.textContent=t("{done} of {all} checked in",{done:checkedInCount(state,c.id),all:c.roster.length});}
    count();
    var grid=h("div",{"class":"s-kids"});
    c.roster.forEach(function(id){
      var p=find(state,id),on=isCheckedIn(state,c.id,id);
      var stateText=h("small",{text:on?t("Present"):beltText(p)});
      var b=btn("",function(){var now=checkIn(state,c.id,id);b.classList.toggle("on",now);b.setAttribute("aria-pressed",String(now));stateText.textContent=now?t("Present"):beltText(p);count();},"s-kid"+(on?" on":""),{"aria-pressed":String(on)});
      b.appendChild(avatar(p));b.appendChild(h("span",null,h("strong",{text:p.name}),stateText));
      grid.appendChild(b);
    });
    if(!c.roster.length)grid.appendChild(h("p",{"class":"s-muted",text:t("No one on this roster yet.")}));
    box.appendChild(meter);box.appendChild(grid);v.appendChild(box);
  }

  // ----- Attendance -----
  function attendanceView(v){
    var today=todayClasses(state);
    if(!ui.classId||!findClass(state,ui.classId))ui.classId=today[0].id;
    v.appendChild(h("div",{"class":"s-head"},h("div",null,h("h2",{text:t("Check-in")}),h("p",{"class":"s-muted",text:t("Pick a class, then tap a student to check them in. Tap again to undo.")}))));
    v.appendChild(h("div",{"class":"s-chips",role:"group","aria-label":t("Today's classes")},today.map(function(c){
      return btn(c.time+" "+t(c.name),function(){ui.classId=c.id;renderSchool();focusView();},"s-chip"+(ui.classId===c.id?" on":""),{"aria-pressed":String(ui.classId===c.id)});
    })));
    rosterView(v,findClass(state,ui.classId),null);
  }

  // ----- Contact list -----
  function contactsView(v){
    if(ui.contact)return contactCard(v,find(state,ui.contact));
    v.appendChild(h("div",{"class":"s-head"},h("div",null,h("h2",{text:t("People")}),
      h("p",{"class":"s-muted",text:t("Find a student, parent or contact at your school and see their plan, belt and membership.")}))));
    var box=card(t("People at this school"));
    var input=h("input",{type:"search","class":"s-input",placeholder:"",value:ui.query,"aria-label":t("Search by name, email or phone"),autocomplete:"off"});
    box.appendChild(h("label",{"class":"s-label",text:t("Search by name, email or phone")}));
    box.appendChild(input);
    var chips=h("div",{"class":"s-chips s-filters",role:"group","aria-label":t("Show")});
    var body=h("tbody");
    function fill(){
      ui.query=input.value;clear(chips);clear(body);
      FILTERS.forEach(function(f){var n=filterContacts(state,f[0],"").length;
        chips.appendChild(btn("",function(){ui.filter=f[0];fill();},"s-chip"+(ui.filter===f[0]?" on":""),{"aria-pressed":String(ui.filter===f[0])}));
        chips.lastChild.appendChild(document.createTextNode(t(f[1])+" "));chips.lastChild.appendChild(h("b",{text:String(n)}));});
      var rows=filterContacts(state,ui.filter,ui.query);
      rows.forEach(function(c){
        var type=contactType(c),open=btn(c.name,function(){ui.contact=c.id;renderSchool();focusView();},"s-name");
        body.appendChild(h("tr",null,
          h("td",null,open,h("small",{text:c.age?t("Age {n}",{n:c.age}):t(c.source||"")})),
          h("td",null,h("span",{"class":"s-tag "+type.toLowerCase(),text:t(type)}),c.status==="past_due"?h("span",{"class":"s-tag warn",text:t("Past due")}):null),
          h("td",{text:t(c.program)}),
          h("td",null,c.belt?h("span",{"class":"s-belt"},h("i",{style:"background:"+BELT_COLORS[c.belt]}),t(c.belt)):"—"),
          h("td",null,c.ends?h("span",{"class":"s-ends"+(c.ends-state.today<62*864e5?" soon":""),text:t("Ends {date}",{date:shortDate(c.ends,LANG)})}):"—"),
          h("td",{text:c.email}),h("td",{text:c.phone})));
      });
      if(!rows.length)body.appendChild(h("tr",null,h("td",{colspan:"7","class":"s-muted",text:t("No one matches that search.")})));
    }
    input.addEventListener("input",fill);
    box.appendChild(chips);
    var table=h("table",{"class":"s-table"},h("thead",null,h("tr",null,["Name","Type","Plan","Belt","Membership ends","Email","Phone"].map(function(x){return h("th",{scope:"col",text:t(x)});}))),body);
    box.appendChild(h("div",{"class":"s-scroll"},table));
    fill();
    v.appendChild(box);
  }
  function contactCard(v,c){
    v.appendChild(btn("← "+t("Back to contacts"),function(){ui.contact=null;renderSchool();focusView();},"s-back"));
    var type=contactType(c);
    v.appendChild(h("section",{"class":"s-card s-person"},avatar(c),h("div",null,h("h2",{text:c.name}),
      h("p",null,h("span",{"class":"s-tag "+type.toLowerCase(),text:t(type)}),
        h("span",{"class":"s-muted",text:" "+(c.kind==="lead"?t(c.stage)+" · "+t(c.source):t(c.program)+" · "+t("{belt} belt, {n} stripes",{belt:t(c.belt),n:c.stripes}))})))));
    var facts=h("dl",{"class":"s-facts"});
    [[t("Phone"),c.phone],[t("Email"),c.email],c.guardian?[t("Parent"),c.guardian]:null,c.price?[t("Membership"),t("{program} unlimited, {price}/mo",{program:t(c.program),price:money(LANG,c.price)})]:null,
     c.ends?[t("Membership ends"),shortDate(c.ends,LANG)]:null,
     c.kind==="student"?[t("Last class"),c.seen===0?t("Today"):t("{days} days ago",{days:c.seen})]:null,c.due?[t("Balance"),t("{amount} past due",{amount:money(LANG,c.due)})]:null].forEach(function(f){if(f){facts.appendChild(h("div",null,h("dt",{text:f[0]}),h("dd",{text:f[1]})));}});
    var info=card(t("Overview"));info.appendChild(facts);
    var notes=h("ul",{"class":"s-notes"});
    function fillNotes(){clear(notes);c.notes.forEach(function(n){notes.appendChild(h("li",null,h("span",{text:n.text}),h("small",{text:n.when})));});if(!c.notes.length)notes.appendChild(h("li",{"class":"s-muted",text:t("No notes yet.")}));}
    var input=h("input",{type:"text","class":"s-input",placeholder:t("Add a note"),"aria-label":t("Add a note about {name}",{name:c.name}),maxlength:String(NOTE_MAX)});
    function add(){if(addNote(state,c.id,input.value)){input.value="";fillNotes();say(t("Note added. It stays in this page only."));}}
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();add();}});
    fillNotes();
    var nb=card(t("Notes"));nb.appendChild(h("div",{"class":"s-send"},input,btn(t("Add"),add,"s-btn")));nb.appendChild(notes);
    v.appendChild(h("div",{"class":"s-two"},info,nb));
  }

  // ----- Lead pipeline -----
  function pipelineView(v){
    var n=counts(state);
    v.appendChild(h("div",{"class":"s-head"},h("div",null,h("p",{"class":"s-kicker",text:t("Lead workspace")}),h("h2",{text:t("Leads")}),
      h("p",{"class":"s-muted",text:t("{open} open · {rate}% win rate",{open:n.open,rate:n.winRate})}))));
    v.appendChild(h("div",{"class":"s-sum"},[["Open leads",n.open,"open"],["Won",n.won,"won"],["Lost",n.lost,"lost"],["Win rate",n.winRate+"%","rate"]].map(function(x){
      return h("div",{"class":"s-sumcard "+x[2]},h("span",{text:t(x[0])}),h("strong",{text:String(x[1])}));
    })));
    var board=h("div",{"class":"s-board"});
    STAGES.forEach(function(stage,i){
      var people=inStage(state,stage);
      board.appendChild(h("section",{"class":"s-col","data-stage":String(i),"aria-label":t(stage)+", "+people.length},
        h("h3",null,h("i",{"aria-hidden":"true"}),t(stage),h("span",{"class":"s-count",text:String(people.length)})),
        people.map(leadCard),people.length?null:h("p",{"class":"s-muted s-none",text:t("No leads here.")})));
    });
    v.appendChild(board);
    var closed=leads(state).filter(function(c){return OUTCOMES.indexOf(c.stage)>=0;});
    if(closed.length)v.appendChild(h("p",{"class":"s-muted s-closed",text:t("Closed: {list}",{list:closed.map(function(c){return c.name+" ("+t(c.stage)+")";}).join(", ")})}));
  }
  function leadCard(c){
    var move=h("select",{"class":"s-move","aria-label":t("Move {name} to",{name:c.name})},h("option",{value:"",text:t("Move to…")}),
      STAGES.concat(OUTCOMES).filter(function(s){return s!==c.stage;}).map(function(s){return h("option",{value:s,text:t(s)});}));
    move.addEventListener("change",function(){if(!move.value)return;moveLead(state,c.id,move.value);say(t("{name} moved to {stage}.",{name:c.name,stage:t(c.stage)}));renderSchool();focusView();});
    var off=function(what){return function(){say(t(what));};};
    return h("article",{"class":"s-lead"},
      h("div",{"class":"s-leadtop"},avatar(c),h("span",{"class":"s-leadname"},h("strong",{text:c.name}),h("small",{text:t(c.program)}),h("small",{text:t(c.source)})),move),
      h("div",{"class":"s-leadact"},btn(t("Call"),off("In HON OS this calls from your school's number. The demo never calls."),"s-pill"),
        btn(t("Text"),off("In HON OS this opens a text from your school's number. The demo never texts."),"s-pill"),
        c.stage==="Trial booked"||c.stage==="Trial done"?null:btn(t("Book trial"),function(){moveLead(state,c.id,"Trial booked");say(t("{name} moved to {stage}.",{name:c.name,stage:t("Trial booked")}));renderSchool();focusView();},"s-pill strong")));
  }

  // ----- Parent app: the real HON Family app, loaded when its tab first opens -----
  var parentEl=host.querySelector("[data-demo-app=parent]");
  var parentLoaded=false;
  function loadParent(){
    if(parentLoaded||!parentEl)return;parentLoaded=true;
    var src=parentEl.getAttribute("data-src");if(!src)return;
    var s=document.createElement("script");s.src=src;s.defer=true;document.body.appendChild(s);
  }

  // ----- tabs and reset -----
  var tabs=[].slice.call(host.querySelectorAll("[role=tab]"));
  function select(tab,focus){
    tabs.forEach(function(x){var on=x===tab;x.setAttribute("aria-selected",String(on));x.tabIndex=on?0:-1;
      var p=document.getElementById(x.getAttribute("aria-controls"));if(p)p.hidden=!on;});
    if(tab.getAttribute("aria-controls")==="demo-parent")loadParent();
    if(focus)tab.focus();
  }
  tabs.forEach(function(x,i){
    x.addEventListener("click",function(){select(x,false);});
    x.addEventListener("keydown",function(e){
      var j=e.key==="ArrowRight"?(i+1)%tabs.length:e.key==="ArrowLeft"?(i-1+tabs.length)%tabs.length:e.key==="Home"?0:e.key==="End"?tabs.length-1:-1;
      if(j>=0){e.preventDefault();select(tabs[j],true);}
    });
  });
  var resetBtn=host.querySelector("[data-demo-reset]");
  if(resetBtn)resetBtn.addEventListener("click",function(){state=createState(null,LANG);ui={view:"dashboard",contact:null,classId:null,filter:"all",query:"",chat:[],mode:ui.mode};renderSchool();say(t("The school demo is back to the sample school. In the parent app, tap Exit and open the sample family again to start over."));});
  host.classList.add("ready");
  renderSchool();
  if(tabs.length){var start=tabs.filter(function(x){return "#"+x.getAttribute("aria-controls")===location.hash;})[0]||tabs[0];select(start,false);}
})(typeof window!=="undefined"?window:globalThis);
