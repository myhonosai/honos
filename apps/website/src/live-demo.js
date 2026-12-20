(function(root){
  "use strict";
  // Live demo (/live-demo/, /ko/live-demo/, /es/live-demo/): the school app, the parent app and Ask HON on a
  // made-up sample school. Everything lives in this page's memory. Nothing is sent or stored, and no AI model is
  // called: Ask HON's answers are fixed rules over the sample data below. Reloading or "Reset demo" starts over.
  // Words shown to visitors go through t(); Korean and Spanish are in live-demo-text.js (HONDemoText).

  var SCHOOL="Sample Martial Arts";
  var STAGES=["New","Trial booked","Trial done","Enrolled"];
  var NOTE_MAX=280, MESSAGE_MAX=280, NOT_SEEN_DAYS=14;

  // People are made up: 555-01xx phone numbers and example.com emails only.
  var STUDENTS=[
    ["Ava Thompson","Kids Karate","Yellow",2,"active",1,"Rachel Thompson"],
    ["Noah Patel","Kids Karate","Orange",1,"active",3,"Priya Patel"],
    ["Mia Rivera","Little Dragons","Orange",2,"active",2,"Jamie Rivera"],
    ["Liam Chen","Teen Karate","Green",0,"past_due",4,"Grace Chen"],
    ["Sofia Martinez","Adult Karate","Blue",3,"active",16,""],
    ["Ethan Brooks","Kids Karate","White",1,"active",21,"Megan Brooks"],
    ["Olivia Kim","Adult Karate","Brown",2,"active",0,""],
    ["Lucas Nguyen","Teen Karate","Purple",1,"past_due",18,"Anh Nguyen"],
    ["Emma Johnson","Little Dragons","White",3,"active",5,"Tyler Johnson"],
    ["Mason Lee","Kids Karate","Yellow",0,"active",1,"Hannah Lee"]
  ];
  var LEADS=[
    ["Zoe Walker","Kids Karate","New","Website form","Chris Walker"],
    ["Daniel Ortiz","Adult Karate","New","Instagram ad",""],
    ["Harper Davis","Little Dragons","Trial booked","Referral from a student's family","Morgan Davis"],
    ["Jack Wilson","Adult Karate","Trial booked","Google search",""],
    ["Lily Moore","Kids Karate","Trial done","Walk-in","Sam Moore"],
    ["Henry Clark","Teen Karate","Trial done","Facebook ad","Jordan Clark"]
  ];
  var PRICES={"Little Dragons":129,"Kids Karate":159,"Teen Karate":159,"Adult Karate":169};
  // [class, hour, minute, minutes long, instructor]
  var WEEKDAY_CLASSES=[["Little Dragons",16,0,30,"Coach Dana"],["Kids Karate",16,45,45,"Sensei Ray"],["Teen Karate",17,45,60,"Sensei Ray"],["Adult Karate",19,0,60,"Sensei Kim"]];
  var SATURDAY_CLASSES=[["Little Dragons",9,0,30,"Coach Dana"],["Kids Karate",10,0,45,"Sensei Ray"],["Family Open Mat",11,0,60,"Sensei Kim"]];
  var SUNDAY_CLASSES=[["Family Open Mat",10,0,60,"Sensei Kim"]];
  var PARENT_CHILD="c3", PARENT_NAME="Jamie Rivera";
  // Data words shown through t(c.program) and the like, so the translation test can check them too.
  var VOCAB=["Little Dragons","Kids Karate","Teen Karate","Adult Karate","Family Open Mat","White","Yellow","Orange","Green","Blue","Purple","Brown",
    "New","Trial booked","Trial done","Enrolled","Website form","Instagram ad","Referral from a student's family","Google search","Walk-in","Facebook ad",
    "Coach Dana","Sensei Ray","Sensei Kim",SCHOOL];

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
      contacts.push({id:"c"+(i+1),kind:"student",name:r[0],program:r[1],belt:r[2],stripes:r[3],status:r[4],seen:r[5],guardian:r[6],
        phone:phone(n),email:emailFor(r[6]||r[0]),price:PRICES[r[1]],due:r[4]==="past_due"?PRICES[r[1]]:0,stage:null,notes:[]});n++;
    });
    LEADS.forEach(function(r,i){
      contacts.push({id:"l"+(i+1),kind:"lead",name:r[0],program:r[1],belt:null,stripes:0,status:"lead",seen:null,guardian:r[4],
        phone:phone(n),email:emailFor(r[4]||r[0]),price:0,due:0,stage:r[2],source:r[3],notes:[]});n++;
    });
    contacts[0].notes.push({text:t("Wants to join the spring belt test."),when:t("Last week")});
    var classes=[];
    for(var d=0;d<7;d++){
      var day=addDays(today,d);
      classesFor(day).forEach(function(c,j){
        var roster=contacts.filter(function(p){return p.kind==="student"&&(p.program===c[0]||(c[0]==="Family Open Mat"&&p.seen<7));}).map(function(p){return p.id;});
        classes.push({id:"k"+d+"-"+j,dayIndex:d,date:day,label:dayLabel(day,today,lang),name:c[0],time:clock(lang,c[1],c[2]),minutes:c[3],instructor:c[4],roster:roster,capacity:c[0]==="Little Dragons"?12:20});
      });
    }
    var bookings={};
    var first=classes.filter(function(c){return c.dayIndex>0&&c.name==="Little Dragons";})[0];
    if(first)bookings[first.id]=true;
    return {lang:lang,today:today,school:SCHOOL,contacts:contacts,classes:classes,checkins:{},bookings:bookings,
      messages:[{from:"school",text:t("Hi Jamie! Belt testing sign-ups for Little Dragons close this Friday. Mia is ready for her next stripe check."),when:t("Yesterday")}]};
  }

  function find(s,id){for(var i=0;i<s.contacts.length;i++)if(s.contacts[i].id===id)return s.contacts[i];return null;}
  function findClass(s,id){for(var i=0;i<s.classes.length;i++)if(s.classes[i].id===id)return s.classes[i];return null;}
  function students(s){return s.contacts.filter(function(c){return c.kind==="student";});}
  function todayClasses(s){return s.classes.filter(function(c){return c.dayIndex===0;});}
  function notSeen(s){return students(s).filter(function(c){return c.seen>=NOT_SEEN_DAYS;}).sort(function(a,b){return b.seen-a.seen;});}
  function pastDue(s){return students(s).filter(function(c){return c.status==="past_due";});}
  function inStage(s,stage){return s.contacts.filter(function(c){return c.stage===stage;});}
  function counts(s){
    return {active:students(s).filter(function(c){return c.status==="active"||c.status==="past_due";}).length,
      pastDue:pastDue(s).length,trials:inStage(s,"Trial booked").length,newLeads:inStage(s,"New").length,notSeen:notSeen(s).length,classesToday:todayClasses(s).length};
  }
  function isCheckedIn(s,classId,personId){return !!(s.checkins[classId]&&s.checkins[classId][personId]);}
  function checkIn(s,classId,personId){
    var c=findClass(s,classId);if(!c||c.roster.indexOf(personId)<0)return false;
    var map=s.checkins[classId]||(s.checkins[classId]={});
    if(map[personId]){delete map[personId];return false;}
    map[personId]=true;var p=find(s,personId);if(p)p.seen=0;return true;
  }
  function checkedInCount(s,classId){var m=s.checkins[classId]||{};return Object.keys(m).length;}
  function moveLead(s,id){
    var c=find(s,id);if(!c||!c.stage)return null;
    var i=STAGES.indexOf(c.stage);if(i<STAGES.length-1)c.stage=STAGES[i+1];return c.stage;
  }
  function addNote(s,id,text){
    var c=find(s,id);text=String(text||"").replace(/\s+/g," ").trim().slice(0,NOTE_MAX);
    if(!c||!text)return null;var note={text:text,when:translate(langOf(s),"Just now")};c.notes.unshift(note);return note;
  }
  function parentClasses(s){
    return s.classes.filter(function(c){return c.dayIndex>0&&(c.roster.indexOf(PARENT_CHILD)>=0||c.name==="Family Open Mat");}).map(function(c){
      return {id:c.id,name:c.name,label:c.label,time:c.time,instructor:c.instructor,booked:!!s.bookings[c.id],spots:Math.max(0,c.capacity-c.roster.length-(s.bookings[c.id]?1:0))};
    });
  }
  function toggleBooking(s,classId){
    var ok=parentClasses(s).some(function(c){return c.id===classId;});if(!ok)return null;
    if(s.bookings[classId])delete s.bookings[classId];else s.bookings[classId]=true;return !!s.bookings[classId];
  }
  function sendParentMessage(s,text){
    var lang=langOf(s);
    text=String(text||"").replace(/\s+/g," ").trim().slice(0,MESSAGE_MAX);if(!text)return null;
    s.messages.push({from:"parent",text:text,when:translate(lang,"Just now")});
    var reply={from:"school",text:translate(lang,"Thanks, Jamie! We got your message. (Demo reply: in HON OS your school's staff answer here from their Messages inbox.)"),when:translate(lang,"Just now")};
    s.messages.push(reply);return reply;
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
      var l=inStage(s,"New");
      return {text:l.length?t("{n} new leads are waiting for a first reply.",{n:l.length}):t("No new leads are waiting."),
        items:l.map(function(c){return c.name+", "+t(c.program)+" ("+t(c.source)+")";})};
    }
    if(rule==="count"){
      var n=counts(s);
      return {text:t("You have {active} active students, {trials} trials booked and {leads} new leads.",{active:n.active,trials:n.trials,leads:n.newLeads}),items:[]};
    }
    return {text:t("In this demo I can answer questions about the sample school. Try one of these:"),items:[],suggestions:SUGGESTIONS.map(function(x){return t(x);})};
  }
  function morningNote(s){
    var n=counts(s);
    return translate(langOf(s),"Good morning! {classes} classes today, {trials} trials booked and {leads} new leads to answer. {gone} students haven't been in for two weeks and {due} families are past due.",
      {classes:n.classesToday,trials:n.trials,leads:n.newLeads,gone:n.notSeen,due:n.pastDue});
  }

  var api={createState:createState,todayClasses:todayClasses,notSeen:notSeen,pastDue:pastDue,counts:counts,isCheckedIn:isCheckedIn,checkIn:checkIn,
    checkedInCount:checkedInCount,moveLead:moveLead,addNote:addNote,parentClasses:parentClasses,toggleBooking:toggleBooking,
    sendParentMessage:sendParentMessage,ask:ask,morningNote:morningNote,translate:translate,STAGES:STAGES,SUGGESTIONS:SUGGESTIONS,VOCAB:VOCAB};
  root.HONDemo=api;
  if(typeof document==="undefined")return;

  // ---------- page ----------
  var host=document.querySelector("[data-live-demo]");
  if(!host)return;
  var LANG=TEXT[document.documentElement.lang]?document.documentElement.lang:"en";
  function t(s,v){return translate(LANG,s,v);}
  var state=createState(null,LANG);
  var ui={schoolView:"dashboard",contact:null,classId:null,parentView:"home",chat:[]};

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
  function initials(name){return name.split(" ").map(function(p){return p.charAt(0);}).join("").slice(0,2);}
  function avatar(c){return h("span",{"class":"d-av","aria-hidden":"true",text:initials(c.name)});}
  function btn(label,on,cls,extra){var a={type:"button","class":cls||"d-btn",on:{click:on},text:label};if(extra)for(var k in extra)a[k]=extra[k];return h("button",a);}
  function beltText(c){return t("{belt} belt",{belt:t(c.belt)});}
  var announcer=host.querySelector("[data-demo-status]");
  function say(msg){if(announcer){announcer.textContent="";announcer.textContent=msg;}}

  // ----- School app -----
  var VIEWS=[["dashboard","Dashboard"],["contacts","Contacts"],["leads","Leads"],["calendar","Calendar"],["checkin","Check-in"]];
  var schoolEl=host.querySelector("[data-demo-app=school]");
  function go(view,extra){ui.schoolView=view;ui.contact=null;ui.classId=null;if(extra)for(var k in extra)ui[k]=extra[k];renderSchool();focusView();}
  function renderSchool(){
    clear(schoolEl);
    var nav=h("nav",{"class":"d-side","aria-label":t("School app menu")},
      h("div",{"class":"d-school"},h("span",{"class":"d-logo","aria-hidden":"true",text:"S"}),h("span",{text:t(SCHOOL)})),
      VIEWS.map(function(v){return btn(t(v[1]),function(){go(v[0]);},"d-nav"+(ui.schoolView===v[0]?" on":""),{"aria-current":ui.schoolView===v[0]?"page":null});}));
    var view=h("div",{"class":"d-view",tabindex:"-1","data-view":ui.schoolView});
    ({dashboard:dashboard,contacts:contactsView,leads:leadsView,calendar:calendarView,checkin:checkinView})[ui.schoolView](view);
    schoolEl.appendChild(h("div",{"class":"d-app"},nav,view));
  }
  function focusView(){var v=schoolEl.querySelector(".d-view");if(v)v.focus({preventScroll:true});}
  function title(text,sub){return h("div",{"class":"d-title"},h("h3",{text:text}),sub?h("p",{"class":"d-sub",text:sub}):null);}
  function dashboard(v){
    var n=counts(state),hr=state.today.getHours();
    v.appendChild(title(t(hr<12?"Good morning":hr<18?"Good afternoon":"Good evening"),t("Here's {school} today.",{school:t(SCHOOL)})));
    var stats=h("div",{"class":"d-stats"});
    [[n.active,"Active students","contacts"],[n.classesToday,"Classes today","calendar"],[n.trials,"Trials booked","leads"],[n.pastDue,"Past due","contacts"]].forEach(function(x){
      var b=btn("",function(){go(x[2]);},"d-stat",{"aria-label":x[0]+" "+t(x[1])});
      b.appendChild(h("strong",{text:String(x[0])}));b.appendChild(h("span",{text:t(x[1])}));stats.appendChild(b);
    });
    v.appendChild(stats);
    v.appendChild(h("div",{"class":"d-card d-hon"},h("span",{"class":"d-orb","aria-hidden":"true"}),h("div",null,h("strong",{text:t("HON's morning note")}),h("p",{text:morningNote(state)}))));
    var list=h("ul",{"class":"d-list"});
    todayClasses(state).forEach(function(c){
      list.appendChild(h("li",null,h("span",{"class":"d-time",text:c.time}),h("span",{"class":"d-grow"},h("strong",{text:t(c.name)}),h("small",{text:t(c.instructor)+" · "+t("{done} of {all} checked in",{done:checkedInCount(state,c.id),all:c.roster.length})})),
        btn(t("Check in"),function(){go("checkin",{classId:c.id});},"d-btn ghost")));
    });
    v.appendChild(h("div",{"class":"d-card"},h("h4",{text:t("Today's classes")}),list));
  }
  function contactsView(v){
    if(ui.contact)return contactCard(v,find(state,ui.contact));
    v.appendChild(title(t("Contacts"),t("{n} people in the sample school",{n:state.contacts.length})));
    var list=h("ul",{"class":"d-list d-people"});
    var input=h("input",{type:"search","class":"d-input",placeholder:t("Search by name, program or belt"),"aria-label":t("Search contacts"),autocomplete:"off"});
    function fill(){
      clear(list);var q=input.value.toLowerCase().trim();
      state.contacts.filter(function(c){return !q||[c.name,c.program,t(c.program),c.belt||"",c.belt?t(c.belt):"",c.stage||"",c.stage?t(c.stage):""].join(" ").toLowerCase().indexOf(q)>=0;}).forEach(function(c){
        var tag=c.kind==="lead"?t(c.stage):c.status==="past_due"?t("Past due"):c.seen>=NOT_SEEN_DAYS?t("Not seen {days}d",{days:c.seen}):beltText(c);
        var row=btn("",function(){ui.contact=c.id;renderSchool();focusView();},"d-row",{"aria-label":t("Open {name}",{name:c.name})});
        row.appendChild(avatar(c));row.appendChild(h("span",{"class":"d-grow"},h("strong",{text:c.name}),h("small",{text:t(c.program)+" · "+t(c.kind==="lead"?"Lead":"Student")})));
        row.appendChild(h("span",{"class":"d-pill"+(c.status==="past_due"||c.seen>=NOT_SEEN_DAYS?" warn":""),text:tag}));
        list.appendChild(h("li",null,row));
      });
      if(!list.firstChild)list.appendChild(h("li",{"class":"d-empty",text:t("No one matches that search.")}));
    }
    input.addEventListener("input",fill);fill();
    v.appendChild(input);v.appendChild(list);
  }
  function contactCard(v,c){
    v.appendChild(btn(t("Back to contacts"),function(){ui.contact=null;renderSchool();focusView();},"d-back"));
    v.appendChild(h("div",{"class":"d-card d-person"},avatar(c),h("div",null,h("h3",{text:c.name}),
      h("p",{"class":"d-sub",text:c.kind==="lead"?t("Lead")+" · "+t(c.stage)+" · "+t(c.source):t(c.program)+" · "+t("{belt} belt, {n} stripes",{belt:t(c.belt),n:c.stripes})}))));
    var facts=h("dl",{"class":"d-facts"});
    [[t("Phone"),c.phone],[t("Email"),c.email],c.guardian?[t("Parent"),c.guardian]:null,c.price?[t("Membership"),t("{program} unlimited, {price}/mo",{program:t(c.program),price:money(LANG,c.price)})]:null,
     c.kind==="student"?[t("Last class"),c.seen===0?t("Today"):t("{days} days ago",{days:c.seen})]:null,c.due?[t("Balance"),t("{amount} past due",{amount:money(LANG,c.due)})]:null].forEach(function(f){if(f){facts.appendChild(h("dt",{text:f[0]}));facts.appendChild(h("dd",{text:f[1]}));}});
    v.appendChild(facts);
    var notes=h("ul",{"class":"d-notes"});
    function fillNotes(){clear(notes);c.notes.forEach(function(n){notes.appendChild(h("li",null,h("span",{text:n.text}),h("small",{text:n.when})));});if(!c.notes.length)notes.appendChild(h("li",{"class":"d-empty",text:t("No notes yet.")}));}
    var input=h("input",{type:"text","class":"d-input",placeholder:t("Add a note"),"aria-label":t("Add a note about {name}",{name:c.name}),maxlength:String(NOTE_MAX)});
    function add(){if(addNote(state,c.id,input.value)){input.value="";fillNotes();say(t("Note added. It stays in this page only."));}}
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();add();}});
    fillNotes();
    v.appendChild(h("div",{"class":"d-card"},h("h4",{text:t("Notes")}),h("div",{"class":"d-add"},input,btn(t("Add"),add,"d-btn")),notes));
  }
  function leadsView(v){
    v.appendChild(title(t("Leads"),t("Move a lead along as the family books and takes a trial.")));
    var board=h("div",{"class":"d-board"});
    STAGES.forEach(function(stage,i){
      var people=inStage(state,stage);
      board.appendChild(h("section",{"class":"d-col","aria-label":t(stage)+", "+people.length},
        h("h4",null,t(stage)+" ",h("span",{"class":"d-count",text:String(people.length)})),
        people.map(function(c){
          return h("div",{"class":"d-lead"},h("strong",{text:c.name}),h("small",{text:t(c.program)+" · "+t(c.source)}),
            i<STAGES.length-1?btn(t("Move to {stage}",{stage:t(STAGES[i+1])}),function(){moveLead(state,c.id);say(t("{name} moved to {stage}.",{name:c.name,stage:t(c.stage)}));renderSchool();focusView();},"d-btn ghost small"):h("span",{"class":"d-pill ok",text:t("Enrolled")}));
        })));
    });
    v.appendChild(board);
  }
  function calendarView(v){
    if(ui.classId)return rosterView(v,findClass(state,ui.classId),true);
    v.appendChild(title(t("Calendar"),t("The next seven days.")));
    var days=h("div",{"class":"d-days"});
    for(var d=0;d<7;d++){
      var k=state.classes.filter(function(c){return c.dayIndex===d;});if(!k.length)continue;
      days.appendChild(h("section",{"class":"d-day"},h("h4",{text:k[0].label}),k.map(function(c){
        var b=btn("",function(){ui.classId=c.id;renderSchool();focusView();},"d-class",{"aria-label":t("{name}, {day} at {time}",{name:t(c.name),day:c.label,time:c.time})});
        b.appendChild(h("span",{"class":"d-time",text:c.time}));b.appendChild(h("strong",{text:t(c.name)}));b.appendChild(h("small",{text:t(c.instructor)+" · "+c.roster.length+"/"+c.capacity}));
        return b;
      })));
    }
    v.appendChild(days);
  }
  function rosterView(v,c,back){
    if(back)v.appendChild(btn(t("Back to calendar"),function(){ui.classId=null;renderSchool();focusView();},"d-back"));
    v.appendChild(title(t(c.name),t("{day} at {time} with {instructor}",{day:c.label,time:c.time,instructor:t(c.instructor)})));
    var meter=h("p",{"class":"d-meter","aria-live":"polite"});
    function count(){meter.textContent=t("{done} of {all} checked in",{done:checkedInCount(state,c.id),all:c.roster.length});}
    count();
    var grid=h("div",{"class":"d-grid"});
    c.roster.forEach(function(id){
      var p=find(state,id),on=isCheckedIn(state,c.id,id);
      var stateText=h("small",{text:beltText(p)+(on?" · "+t("In"):"")});
      var b=btn("",function(){var now=checkIn(state,c.id,id);b.classList.toggle("on",now);b.setAttribute("aria-pressed",String(now));stateText.textContent=beltText(p)+(now?" · "+t("In"):"");count();},"d-kid"+(on?" on":""),{"aria-pressed":String(on)});
      b.appendChild(avatar(p));b.appendChild(h("span",{text:p.name}));b.appendChild(stateText);
      grid.appendChild(b);
    });
    v.appendChild(meter);v.appendChild(grid);
  }
  function checkinView(v){
    var today=todayClasses(state);
    if(!ui.classId||!findClass(state,ui.classId))ui.classId=today[0].id;
    var pick=h("div",{"class":"d-tabs",role:"group","aria-label":t("Today's classes")});
    today.forEach(function(c){pick.appendChild(btn(c.time+" "+t(c.name),function(){ui.classId=c.id;renderSchool();focusView();},"d-chip"+(ui.classId===c.id?" on":""),{"aria-pressed":String(ui.classId===c.id)}));});
    v.appendChild(h("p",{"class":"d-sub",text:t("Tap a student to check them in. Tap again to undo.")}));
    v.appendChild(pick);
    rosterView(v,findClass(state,ui.classId),false);
  }

  // ----- Parent app -----
  var parentEl=host.querySelector("[data-demo-app=parent]");
  var PVIEWS=[["home","Home"],["book","Book"],["messages","Messages"],["progress","Progress"]];
  function renderParent(){
    clear(parentEl);
    var child=find(state,PARENT_CHILD);
    var screen=h("div",{"class":"p-screen",tabindex:"-1"});
    ({home:pHome,book:pBook,messages:pMessages,progress:pProgress})[ui.parentView](screen,child);
    var tabs=h("nav",{"class":"p-tabs","aria-label":t("Parent app menu")},PVIEWS.map(function(v){
      return btn(t(v[1]),function(){ui.parentView=v[0];renderParent();var sc=parentEl.querySelector(".p-screen");if(sc)sc.focus({preventScroll:true});},"p-tab"+(ui.parentView===v[0]?" on":""),{"aria-current":ui.parentView===v[0]?"page":null});
    }));
    parentEl.appendChild(h("div",{"class":"p-phone"},h("div",{"class":"p-top"},h("span",{text:t(SCHOOL)}),h("small",{text:t("Signed in as {name}",{name:PARENT_NAME})})),screen,tabs));
  }
  function stripes(n){var s=h("span",{"class":"p-stripes",role:"img","aria-label":t("{n} of 4 stripes",{n:n})});for(var i=0;i<4;i++)s.appendChild(h("i",{"class":i<n?"on":null}));return s;}
  function pHome(v,child){
    var next=parentClasses(state).filter(function(c){return c.booked;})[0];
    v.appendChild(h("h3",{text:t("Hi Jamie")}));
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:t("Next class for Mia")}),h("strong",{text:next?t(next.name)+", "+next.label+" "+next.time:t("No class booked")}),
      btn(t(next?"Change booking":"Book a class"),function(){ui.parentView="book";renderParent();},"d-btn small")));
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:t("Belt progress")}),h("strong",{text:beltText(child)}),stripes(child.stripes)));
    var last=state.messages[state.messages.length-1];
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:t("Latest message")}),h("p",{text:last.text})));
  }
  function pBook(v){
    v.appendChild(h("h3",{text:t("Book a class")}));
    var list=h("ul",{"class":"p-list"});
    parentClasses(state).forEach(function(c){
      list.appendChild(h("li",{"class":c.booked?"booked":null},h("span",{"class":"d-grow"},h("strong",{text:t(c.name)}),h("small",{text:c.label+" · "+c.time+" · "+t("{n} spots left",{n:c.spots})})),
        btn(t(c.booked?"Cancel":"Book"),function(){var now=toggleBooking(state,c.id);say(now?t("Booked {name}, {day}.",{name:t(c.name),day:c.label}):t("Booking cancelled."));renderParent();},"d-btn small"+(c.booked?" ghost":""))));
    });
    v.appendChild(list);
  }
  function pMessages(v){
    v.appendChild(h("h3",{text:t("Messages")}));
    var log=h("ol",{"class":"p-chat","aria-live":"polite"});
    state.messages.forEach(function(m){log.appendChild(h("li",{"class":m.from},h("p",{text:m.text}),h("small",{text:(m.from==="parent"?t("You"):t(SCHOOL))+" · "+m.when})));});
    var input=h("input",{type:"text","class":"d-input",placeholder:t("Message the school"),"aria-label":t("Message the school"),maxlength:String(MESSAGE_MAX)});
    function send(){if(sendParentMessage(state,input.value)){renderParent();var i=parentEl.querySelector(".p-send input");if(i)i.focus();}}
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();send();}});
    v.appendChild(log);v.appendChild(h("div",{"class":"d-add p-send"},input,btn(t("Send"),send,"d-btn")));
  }
  function pProgress(v,child){
    v.appendChild(h("h3",{text:t("Mia's progress")}));
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:t("Current rank")}),h("strong",{text:beltText(child)}),stripes(child.stripes),h("p",{text:t("Two more stripes and Mia can test for her next belt.")})));
    var booked=parentClasses(state).filter(function(c){return c.booked;}).length;
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:t("This month")}),h("strong",{text:t("9 classes attended")}),h("p",{text:t("{n} more booked this week.",{n:booked})})));
  }

  // ----- Ask HON -----
  var honEl=host.querySelector("[data-demo-app=hon]");
  function renderHon(){
    clear(honEl);
    var log=h("ol",{"class":"h-chat","aria-live":"polite"});
    if(!ui.chat.length)ui.chat.push({from:"hon",text:t("Hi, I'm HON. Ask me about the sample school: who is past due, who hasn't been in, today's classes or trials."),items:[],suggestions:SUGGESTIONS.slice(0,4).map(function(x){return t(x);})});
    ui.chat.forEach(function(m){
      var li=h("li",{"class":m.from},h("p",{text:m.text}));
      if(m.items&&m.items.length)li.appendChild(h("ul",null,m.items.map(function(i){return h("li",{text:i});})));
      if(m.suggestions&&m.suggestions.length)li.appendChild(h("div",{"class":"h-sugg"},m.suggestions.map(function(sg){return btn(sg,function(){send(sg);},"d-chip");})));
      log.appendChild(li);
    });
    var input=h("input",{type:"text","class":"d-input",placeholder:t("Ask HON about the sample school"),"aria-label":t("Your question for HON"),maxlength:"200"});
    function send(q){q=String(q||"").trim().slice(0,200);if(!q)return;ui.chat.push({from:"you",text:q});var a=ask(state,q);ui.chat.push({from:"hon",text:a.text,items:a.items,suggestions:a.suggestions});
      if(ui.chat.length>40)ui.chat.splice(1,ui.chat.length-40);renderHon();var i=honEl.querySelector(".h-send input");if(i)i.focus({preventScroll:true});var l=honEl.querySelector(".h-chat");if(l)l.scrollTop=l.scrollHeight;}
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();send(input.value);}});
    honEl.appendChild(h("div",{"class":"h-wrap"},h("div",{"class":"h-head"},h("span",{"class":"d-orb","aria-hidden":"true"}),h("strong",{text:t("Ask HON")}),h("small",{text:t("Demo answers from the sample school")})),
      log,h("div",{"class":"h-quick"},SUGGESTIONS.map(function(sg){return btn(t(sg),function(){send(t(sg));},"d-chip");})),h("div",{"class":"d-add h-send"},input,btn(t("Ask"),function(){send(input.value);},"d-btn"))));
  }

  // ----- tabs and reset -----
  var tabs=[].slice.call(host.querySelectorAll("[role=tab]"));
  function select(tab,focus){
    tabs.forEach(function(x){var on=x===tab;x.setAttribute("aria-selected",String(on));x.tabIndex=on?0:-1;
      var p=document.getElementById(x.getAttribute("aria-controls"));if(p)p.hidden=!on;});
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
  if(resetBtn)resetBtn.addEventListener("click",function(){state=createState(null,LANG);ui={schoolView:"dashboard",contact:null,classId:null,parentView:"home",chat:[]};renderAll();say(t("The demo is back to the sample school."));});
  function renderAll(){renderSchool();renderParent();renderHon();}
  host.classList.add("ready");
  renderAll();
  if(tabs.length){var start=tabs.filter(function(x){return "#"+x.getAttribute("aria-controls")===location.hash;})[0]||tabs[0];select(start,false);}
})(typeof window!=="undefined"?window:globalThis);
