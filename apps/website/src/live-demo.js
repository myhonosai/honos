(function(root){
  "use strict";
  // Live demo (/live-demo/): the school app, the parent app and Ask HON on a made-up sample school.
  // Everything lives in this page's memory. Nothing is sent or stored, and no AI model is called:
  // Ask HON's answers are fixed rules over the sample data below. Reloading or "Reset demo" starts over.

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
    ["Harper Davis","Little Dragons","Trial booked","Referral from Ava's family","Morgan Davis"],
    ["Jack Wilson","Adult Karate","Trial booked","Google search",""],
    ["Lily Moore","Kids Karate","Trial done","Walk-in","Sam Moore"],
    ["Henry Clark","Teen Karate","Trial done","Facebook ad","Jordan Clark"]
  ];
  var PLANS={"Little Dragons":"Little Dragons, $129/mo","Kids Karate":"Kids unlimited, $159/mo","Teen Karate":"Teen unlimited, $159/mo","Adult Karate":"Adult unlimited, $169/mo"};
  var WEEKDAY_CLASSES=[["Little Dragons","4:00 pm",30,"Coach Dana"],["Kids Karate","4:45 pm",45,"Sensei Ray"],["Teen Karate","5:45 pm",60,"Sensei Ray"],["Adult Karate","7:00 pm",60,"Sensei Kim"]];
  var SATURDAY_CLASSES=[["Little Dragons","9:00 am",30,"Coach Dana"],["Kids Karate","10:00 am",45,"Sensei Ray"],["Family Open Mat","11:00 am",60,"Sensei Kim"]];
  var SUNDAY_CLASSES=[["Family Open Mat","10:00 am",60,"Sensei Kim"]];
  var PARENT_CHILD="c3", PARENT_NAME="Jamie Rivera";

  function phone(n){return "(805) 555-01"+(n<10?"0":"")+n;}
  function emailFor(name){return name.toLowerCase().replace(/[^a-z]+/g,".")+"@example.com";}
  function addDays(d,n){var x=new Date(d.getFullYear(),d.getMonth(),d.getDate());x.setDate(x.getDate()+n);return x;}
  function dayLabel(d,today){
    var diff=Math.round((addDays(d,0)-addDays(today,0))/864e5);
    if(diff===0)return "Today";if(diff===1)return "Tomorrow";
    return d.toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"});
  }
  function classesFor(day){var w=day.getDay();return w===0?SUNDAY_CLASSES:w===6?SATURDAY_CLASSES:WEEKDAY_CLASSES;}

  function createState(today){
    today=today?new Date(today.getTime()):new Date();
    var contacts=[],n=1;
    STUDENTS.forEach(function(r,i){
      contacts.push({id:"c"+(i+1),kind:"student",name:r[0],program:r[1],belt:r[2],stripes:r[3],status:r[4],seen:r[5],guardian:r[6],
        phone:phone(n),email:emailFor(r[6]||r[0]),plan:PLANS[r[1]],due:r[4]==="past_due"?(r[1]==="Teen Karate"?159:129):0,stage:null,notes:[]});n++;
    });
    LEADS.forEach(function(r,i){
      contacts.push({id:"l"+(i+1),kind:"lead",name:r[0],program:r[1],belt:null,stripes:0,status:"lead",seen:null,guardian:r[4],
        phone:phone(n),email:emailFor(r[4]||r[0]),plan:null,due:0,stage:r[2],source:r[3],notes:[]});n++;
    });
    contacts[0].notes.push({text:"Wants to join the spring belt test.",when:"Last week"});
    var classes=[];
    for(var d=0;d<7;d++){
      var day=addDays(today,d);
      classesFor(day).forEach(function(c,j){
        var roster=contacts.filter(function(p){return p.kind==="student"&&(p.program===c[0]||(c[0]==="Family Open Mat"&&p.seen<7));}).map(function(p){return p.id;});
        classes.push({id:"k"+d+"-"+j,dayIndex:d,date:day,label:dayLabel(day,today),name:c[0],time:c[1],minutes:c[2],instructor:c[3],roster:roster,capacity:c[0]==="Little Dragons"?12:20});
      });
    }
    var bookings={};
    var first=classes.filter(function(c){return c.dayIndex>0&&c.name==="Little Dragons";})[0];
    if(first)bookings[first.id]=true;
    return {today:today,school:SCHOOL,contacts:contacts,classes:classes,checkins:{},bookings:bookings,
      messages:[{from:"school",text:"Hi Jamie! Belt testing sign-ups for Little Dragons close this Friday. Mia is ready for her next stripe check.",when:"Yesterday"}]};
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
    if(!c||!text)return null;var note={text:text,when:"Just now"};c.notes.unshift(note);return note;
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
    text=String(text||"").replace(/\s+/g," ").trim().slice(0,MESSAGE_MAX);if(!text)return null;
    s.messages.push({from:"parent",text:text,when:"Just now"});
    var reply={from:"school",text:"Thanks, Jamie! We got your message. (Demo reply: in HON OS your school's staff answer here from their Messages inbox.)",when:"Just now"};
    s.messages.push(reply);return reply;
  }

  var SUGGESTIONS=["Who is past due?","Who hasn't been in for two weeks?","Which trials are booked this week?","What classes are on today?","Write a follow-up text","Show new leads"];
  function ask(s,question){
    var q=String(question||"").toLowerCase();
    var list=function(people,fmt){return people.map(fmt);};
    if(/past.?due|overdue|owe|late pay|unpaid/.test(q)){
      var due=pastDue(s),sum=due.reduce(function(t,c){return t+c.due;},0);
      return {text:due.length?due.length+" families are past due, $"+sum+" in all. I'd start with a friendly reminder text.":"Nobody is past due right now.",items:list(due,function(c){return c.name+", "+c.program+", $"+c.due+" past due";})};
    }
    if(/seen|absent|miss|haven|not been|two weeks|2 weeks|at.?risk|quit/.test(q)){
      var gone=notSeen(s);
      return {text:gone.length?gone.length+" students haven't trained in "+NOT_SEEN_DAYS+" days or more. A personal text this week usually brings them back.":"Everyone has been in during the last two weeks.",items:list(gone,function(c){return c.name+", last in "+c.seen+" days ago ("+c.program+")";})};
    }
    if(/trial/.test(q)){
      var t=inStage(s,"Trial booked");
      return {text:t.length?t.length+" trials are booked. I can send each family a reminder the day before.":"No trials are booked yet.",items:list(t,function(c){return c.name+", "+c.program+" ("+c.source+")";})};
    }
    if(/today|schedule|class/.test(q)){
      var k=todayClasses(s);
      return {text:"You have "+k.length+" classes today.",items:list(k,function(c){return c.time+" "+c.name+" with "+c.instructor+", "+c.roster.length+" on the roster";})};
    }
    if(/text|follow|message|write|draft/.test(q)){
      var who=notSeen(s)[0]||students(s)[0],first=who.name.split(" ")[0],next=s.classes.filter(function(c){return c.dayIndex>0&&c.roster.indexOf(who.id)>=0;})[0];
      var draft="Hi "+(who.guardian?who.guardian.split(" ")[0]:first)+", we've missed "+(who.guardian?first:"you")+" on the mat! "+(next?"The next "+next.name+" class is "+(/^(Today|Tomorrow)$/.test(next.label)?next.label.toLowerCase():"on "+next.label)+" at "+next.time+". ":"")+"Want us to save a spot? - "+SCHOOL;
      return {text:"Here's a draft for "+who.name+". In HON OS your team reviews a draft before anything is sent, unless the owner turns on automatic sending.",items:[draft]};
    }
    if(/lead|new|inquir/.test(q)){
      var l=inStage(s,"New");
      return {text:l.length?l.length+" new leads are waiting for a first reply.":"No new leads are waiting.",items:list(l,function(c){return c.name+", "+c.program+" ("+c.source+")";})};
    }
    if(/how many|student|count|total/.test(q)){
      var n=counts(s);
      return {text:"You have "+n.active+" active students, "+n.trials+" trials booked and "+n.newLeads+" new leads.",items:[]};
    }
    return {text:"In this demo I can answer questions about the sample school. Try one of these:",items:[],suggestions:SUGGESTIONS.slice()};
  }
  function morningNote(s){
    var n=counts(s);
    return "Good morning! "+n.classesToday+" classes today, "+n.trials+" trials booked and "+n.newLeads+" new leads to answer. "+n.notSeen+" students haven't been in for two weeks and "+n.pastDue+" families are past due.";
  }

  var api={createState:createState,todayClasses:todayClasses,notSeen:notSeen,pastDue:pastDue,counts:counts,isCheckedIn:isCheckedIn,checkIn:checkIn,
    checkedInCount:checkedInCount,moveLead:moveLead,addNote:addNote,parentClasses:parentClasses,toggleBooking:toggleBooking,
    sendParentMessage:sendParentMessage,ask:ask,morningNote:morningNote,STAGES:STAGES,SUGGESTIONS:SUGGESTIONS};
  root.HONDemo=api;
  if(typeof document==="undefined")return;

  // ---------- page ----------
  var host=document.querySelector("[data-live-demo]");
  if(!host)return;
  var state=createState();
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
  var announcer=host.querySelector("[data-demo-status]");
  function say(msg){if(announcer){announcer.textContent="";announcer.textContent=msg;}}

  // ----- School app -----
  var VIEWS=[["dashboard","Dashboard"],["contacts","Contacts"],["leads","Leads"],["calendar","Calendar"],["checkin","Check-in"]];
  var schoolEl=host.querySelector("[data-demo-app=school]");
  function renderSchool(){
    clear(schoolEl);
    var nav=h("nav",{"class":"d-side","aria-label":"School app menu"},
      h("div",{"class":"d-school"},h("span",{"class":"d-logo","aria-hidden":"true",text:"S"}),h("span",{text:SCHOOL})),
      VIEWS.map(function(v){return btn(v[1],function(){ui.schoolView=v[0];ui.contact=null;ui.classId=null;renderSchool();focusView();},"d-nav"+(ui.schoolView===v[0]?" on":""),{"aria-current":ui.schoolView===v[0]?"page":null});}));
    var view=h("div",{"class":"d-view",tabindex:"-1","data-view":ui.schoolView});
    ({dashboard:dashboard,contacts:contactsView,leads:leadsView,calendar:calendarView,checkin:checkinView})[ui.schoolView](view);
    schoolEl.appendChild(h("div",{"class":"d-app"},nav,view));
  }
  function focusView(){var v=schoolEl.querySelector(".d-view");if(v)v.focus({preventScroll:true});}
  function title(text,sub){return h("div",{"class":"d-title"},h("h3",{text:text}),sub?h("p",{"class":"d-sub",text:sub}):null);}
  function stat(n,label,view){return btn("",function(){ui.schoolView=view;renderSchool();focusView();},"d-stat",{"aria-label":n+" "+label});}
  function dashboard(v){
    var n=counts(state);
    var hr=state.today.getHours();
    v.appendChild(title(hr<12?"Good morning":hr<18?"Good afternoon":"Good evening","Here's "+SCHOOL+" today."));
    var stats=h("div",{"class":"d-stats"});
    [[n.active,"Active students","contacts"],[n.classesToday,"Classes today","calendar"],[n.trials,"Trials booked","leads"],[n.pastDue,"Past due","contacts"]].forEach(function(x){
      var b=stat(x[0],x[1],x[2]);b.appendChild(h("strong",{text:String(x[0])}));b.appendChild(h("span",{text:x[1]}));stats.appendChild(b);
    });
    v.appendChild(stats);
    v.appendChild(h("div",{"class":"d-card d-hon"},h("span",{"class":"d-orb","aria-hidden":"true"}),h("div",null,h("strong",{text:"HON's morning note"}),h("p",{text:morningNote(state)}))));
    var list=h("ul",{"class":"d-list"});
    todayClasses(state).forEach(function(c){
      list.appendChild(h("li",null,h("span",{"class":"d-time",text:c.time}),h("span",{"class":"d-grow"},h("strong",{text:c.name}),h("small",{text:c.instructor+" · "+checkedInCount(state,c.id)+" of "+c.roster.length+" checked in"})),
        btn("Check in",function(){ui.schoolView="checkin";ui.classId=c.id;renderSchool();focusView();},"d-btn ghost")));
    });
    v.appendChild(h("div",{"class":"d-card"},h("h4",{text:"Today's classes"}),list));
  }
  function contactsView(v){
    if(ui.contact)return contactCard(v,find(state,ui.contact));
    v.appendChild(title("Contacts",state.contacts.length+" people in the sample school"));
    var list=h("ul",{"class":"d-list d-people"});
    var input=h("input",{type:"search","class":"d-input",placeholder:"Search by name, program or belt","aria-label":"Search contacts",autocomplete:"off"});
    function fill(){
      clear(list);var q=input.value.toLowerCase().trim();
      state.contacts.filter(function(c){return !q||(c.name+" "+c.program+" "+(c.belt||"")+" "+(c.stage||"")).toLowerCase().indexOf(q)>=0;}).forEach(function(c){
        var tag=c.kind==="lead"?c.stage:c.status==="past_due"?"Past due":c.seen>=NOT_SEEN_DAYS?"Not seen "+c.seen+"d":c.belt+" belt";
        list.appendChild(h("li",null,btn("",function(){ui.contact=c.id;renderSchool();focusView();},"d-row",{"aria-label":"Open "+c.name})));
        var row=list.lastChild.firstChild;row.appendChild(avatar(c));row.appendChild(h("span",{"class":"d-grow"},h("strong",{text:c.name}),h("small",{text:c.program+(c.kind==="lead"?" · Lead":" · Student")})));
        row.appendChild(h("span",{"class":"d-pill"+(c.status==="past_due"||c.seen>=NOT_SEEN_DAYS?" warn":""),text:tag}));
      });
      if(!list.firstChild)list.appendChild(h("li",{"class":"d-empty",text:"No one matches that search."}));
    }
    input.addEventListener("input",fill);fill();
    v.appendChild(input);v.appendChild(list);
  }
  function contactCard(v,c){
    v.appendChild(btn("Back to contacts",function(){ui.contact=null;renderSchool();focusView();},"d-back"));
    v.appendChild(h("div",{"class":"d-card d-person"},avatar(c),h("div",null,h("h3",{text:c.name}),h("p",{"class":"d-sub",text:c.kind==="lead"?"Lead · "+c.stage+" · "+c.source:c.program+" · "+c.belt+" belt, "+c.stripes+" stripes"}))));
    var facts=h("dl",{"class":"d-facts"});
    [["Phone",c.phone],["Email",c.email],c.guardian?["Parent",c.guardian]:null,c.plan?["Membership",c.plan]:null,
     c.kind==="student"?["Last class",c.seen===0?"Today":c.seen+" days ago"]:null,c.due?["Balance","$"+c.due+" past due"]:null].forEach(function(f){if(f){facts.appendChild(h("dt",{text:f[0]}));facts.appendChild(h("dd",{text:f[1]}));}});
    v.appendChild(facts);
    var notes=h("ul",{"class":"d-notes"});
    function fillNotes(){clear(notes);c.notes.forEach(function(n){notes.appendChild(h("li",null,h("span",{text:n.text}),h("small",{text:n.when})));});if(!c.notes.length)notes.appendChild(h("li",{"class":"d-empty",text:"No notes yet."}));}
    var input=h("input",{type:"text","class":"d-input",placeholder:"Add a note","aria-label":"Add a note about "+c.name,maxlength:String(NOTE_MAX)});
    function add(){if(addNote(state,c.id,input.value)){input.value="";fillNotes();say("Note added. It stays in this page only.");}}
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();add();}});
    fillNotes();
    v.appendChild(h("div",{"class":"d-card"},h("h4",{text:"Notes"}),h("div",{"class":"d-add"},input,btn("Add",add,"d-btn")),notes));
  }
  function leadsView(v){
    v.appendChild(title("Leads","Move a lead along as the family books and takes a trial."));
    var board=h("div",{"class":"d-board"});
    STAGES.forEach(function(stage,i){
      var people=inStage(state,stage);
      board.appendChild(h("section",{"class":"d-col","aria-label":stage+", "+people.length},
        h("h4",null,stage+" ",h("span",{"class":"d-count",text:String(people.length)})),
        people.map(function(c){
          return h("div",{"class":"d-lead"},h("strong",{text:c.name}),h("small",{text:c.program+" · "+c.source}),
            i<STAGES.length-1?btn("Move to "+STAGES[i+1],function(){moveLead(state,c.id);say(c.name+" moved to "+c.stage+".");renderSchool();focusView();},"d-btn ghost small"):h("span",{"class":"d-pill ok",text:"Enrolled"}));
        })));
    });
    v.appendChild(board);
  }
  function calendarView(v){
    if(ui.classId)return rosterView(v,findClass(state,ui.classId),"calendar");
    v.appendChild(title("Calendar","The next seven days."));
    var days=h("div",{"class":"d-days"});
    for(var d=0;d<7;d++){
      var k=state.classes.filter(function(c){return c.dayIndex===d;});if(!k.length)continue;
      days.appendChild(h("section",{"class":"d-day"},h("h4",{text:k[0].label}),k.map(function(c){
        return btn("",function(){ui.classId=c.id;renderSchool();focusView();},"d-class",{"aria-label":c.name+", "+c.label+" at "+c.time});
      })));
      var buttons=days.lastChild.querySelectorAll(".d-class");
      k.forEach(function(c,i){buttons[i].appendChild(h("span",{"class":"d-time",text:c.time}));buttons[i].appendChild(h("strong",{text:c.name}));buttons[i].appendChild(h("small",{text:c.instructor+" · "+c.roster.length+"/"+c.capacity}));});
    }
    v.appendChild(days);
  }
  function rosterView(v,c,back){
    if(back)v.appendChild(btn("Back to calendar",function(){ui.classId=null;renderSchool();focusView();},"d-back"));
    v.appendChild(title(c.name,c.label+" at "+c.time+" with "+c.instructor));
    var meter=h("p",{"class":"d-meter","aria-live":"polite",text:checkedInCount(state,c.id)+" of "+c.roster.length+" checked in"});
    var grid=h("div",{"class":"d-grid"});
    c.roster.forEach(function(id){
      var p=find(state,id),on=isCheckedIn(state,c.id,id);
      var b=btn("",function(){var now=checkIn(state,c.id,id);b.classList.toggle("on",now);b.setAttribute("aria-pressed",String(now));
        meter.textContent=checkedInCount(state,c.id)+" of "+c.roster.length+" checked in";},"d-kid"+(on?" on":""),{"aria-pressed":String(on)});
      b.appendChild(avatar(p));b.appendChild(h("span",{text:p.name}));b.appendChild(h("small",{text:p.belt+" belt"}));
      grid.appendChild(b);
    });
    v.appendChild(meter);v.appendChild(grid);
  }
  function checkinView(v){
    var today=todayClasses(state);
    if(!ui.classId||!findClass(state,ui.classId))ui.classId=today[0].id;
    var pick=h("div",{"class":"d-tabs",role:"group","aria-label":"Today's classes"});
    today.forEach(function(c){pick.appendChild(btn(c.time+" "+c.name,function(){ui.classId=c.id;renderSchool();focusView();},"d-chip"+(ui.classId===c.id?" on":""),{"aria-pressed":String(ui.classId===c.id)}));});
    v.appendChild(h("p",{"class":"d-sub",text:"Tap a student to check them in. Tap again to undo."}));
    v.appendChild(pick);
    rosterView(v,findClass(state,ui.classId),null);
  }

  // ----- Parent app -----
  var parentEl=host.querySelector("[data-demo-app=parent]");
  var PVIEWS=[["home","Home"],["book","Book"],["messages","Messages"],["progress","Progress"]];
  function renderParent(){
    clear(parentEl);
    var child=find(state,PARENT_CHILD);
    var screen=h("div",{"class":"p-screen",tabindex:"-1"});
    ({home:pHome,book:pBook,messages:pMessages,progress:pProgress})[ui.parentView](screen,child);
    var tabs=h("nav",{"class":"p-tabs","aria-label":"Parent app menu"},PVIEWS.map(function(v){
      return btn(v[1],function(){ui.parentView=v[0];renderParent();var sc=parentEl.querySelector(".p-screen");if(sc)sc.focus({preventScroll:true});},"p-tab"+(ui.parentView===v[0]?" on":""),{"aria-current":ui.parentView===v[0]?"page":null});
    }));
    parentEl.appendChild(h("div",{"class":"p-phone"},h("div",{"class":"p-top"},h("span",{text:SCHOOL}),h("small",{text:"Signed in as "+PARENT_NAME})),screen,tabs));
  }
  function stripes(n){var s=h("span",{"class":"p-stripes","aria-label":n+" of 4 stripes"});for(var i=0;i<4;i++)s.appendChild(h("i",{"class":i<n?"on":null}));return s;}
  function pHome(v,child){
    var next=parentClasses(state).filter(function(c){return c.booked;})[0];
    v.appendChild(h("h3",{text:"Hi Jamie"}));
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:"Next class for Mia"}),next?h("strong",{text:next.name+", "+next.label+" "+next.time}):h("strong",{text:"No class booked"}),
      btn(next?"Change booking":"Book a class",function(){ui.parentView="book";renderParent();},"d-btn small")));
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:"Belt progress"}),h("strong",{text:child.belt+" belt"}),stripes(child.stripes)));
    var last=state.messages[state.messages.length-1];
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:"Latest message"}),h("p",{text:last.text})));
  }
  function pBook(v){
    v.appendChild(h("h3",{text:"Book a class"}));
    var list=h("ul",{"class":"p-list"});
    parentClasses(state).forEach(function(c){
      list.appendChild(h("li",{"class":c.booked?"booked":null},h("span",{"class":"d-grow"},h("strong",{text:c.name}),h("small",{text:c.label+" · "+c.time+" · "+c.spots+" spots left"})),
        btn(c.booked?"Cancel":"Book",function(){var now=toggleBooking(state,c.id);say(now?"Booked "+c.name+", "+c.label+".":"Booking cancelled.");renderParent();},"d-btn small"+(c.booked?" ghost":""))));
    });
    v.appendChild(list);
  }
  function pMessages(v){
    v.appendChild(h("h3",{text:"Messages"}));
    var log=h("ol",{"class":"p-chat","aria-live":"polite"});
    state.messages.forEach(function(m){log.appendChild(h("li",{"class":m.from},h("p",{text:m.text}),h("small",{text:(m.from==="parent"?"You":SCHOOL)+" · "+m.when})));});
    var input=h("input",{type:"text","class":"d-input",placeholder:"Message the school","aria-label":"Message the school",maxlength:String(MESSAGE_MAX)});
    function send(){if(sendParentMessage(state,input.value)){renderParent();var i=parentEl.querySelector(".p-send input");if(i)i.focus();}}
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();send();}});
    v.appendChild(log);v.appendChild(h("div",{"class":"d-add p-send"},input,btn("Send",send,"d-btn")));
    log.scrollTop=log.scrollHeight;
  }
  function pProgress(v,child){
    v.appendChild(h("h3",{text:"Mia's progress"}));
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:"Current rank"}),h("strong",{text:child.belt+" belt"}),stripes(child.stripes),h("p",{text:"Two more stripes and Mia can test for her next belt."})));
    var booked=parentClasses(state).filter(function(c){return c.booked;}).length;
    v.appendChild(h("div",{"class":"p-card"},h("small",{text:"This month"}),h("strong",{text:"9 classes attended"}),h("p",{text:booked+" more booked this week."})));
  }

  // ----- Ask HON -----
  var honEl=host.querySelector("[data-demo-app=hon]");
  function renderHon(){
    clear(honEl);
    var log=h("ol",{"class":"h-chat","aria-live":"polite"});
    if(!ui.chat.length)ui.chat.push({from:"hon",text:"Hi, I'm HON. Ask me about the sample school: who is past due, who hasn't been in, today's classes or trials.",items:[],suggestions:SUGGESTIONS.slice(0,4)});
    ui.chat.forEach(function(m){
      var li=h("li",{"class":m.from},h("p",{text:m.text}));
      if(m.items&&m.items.length)li.appendChild(h("ul",null,m.items.map(function(i){return h("li",{text:i});})));
      if(m.suggestions&&m.suggestions.length)li.appendChild(h("div",{"class":"h-sugg"},m.suggestions.map(function(sg){return btn(sg,function(){send(sg);},"d-chip");})));
      log.appendChild(li);
    });
    var input=h("input",{type:"text","class":"d-input",placeholder:"Ask HON about the sample school","aria-label":"Your question for HON",maxlength:"200"});
    function send(q){q=String(q||"").trim().slice(0,200);if(!q)return;ui.chat.push({from:"you",text:q});var a=ask(state,q);ui.chat.push({from:"hon",text:a.text,items:a.items,suggestions:a.suggestions});
      if(ui.chat.length>40)ui.chat.splice(1,ui.chat.length-40);renderHon();var i=honEl.querySelector(".h-send input");if(i)i.focus({preventScroll:true});var l=honEl.querySelector(".h-chat");if(l)l.scrollTop=l.scrollHeight;}
    input.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();send(input.value);}});
    honEl.appendChild(h("div",{"class":"h-wrap"},h("div",{"class":"h-head"},h("span",{"class":"d-orb","aria-hidden":"true"}),h("strong",{text:"Ask HON"}),h("small",{text:"Demo answers from the sample school"})),
      log,h("div",{"class":"h-quick"},SUGGESTIONS.map(function(sg){return btn(sg,function(){send(sg);},"d-chip");})),h("div",{"class":"d-add h-send"},input,btn("Ask",function(){send(input.value);},"d-btn"))));
  }

  // ----- tabs and reset -----
  var tabs=[].slice.call(host.querySelectorAll("[role=tab]"));
  function select(tab,focus){
    tabs.forEach(function(t){var on=t===tab;t.setAttribute("aria-selected",String(on));t.tabIndex=on?0:-1;
      var p=document.getElementById(t.getAttribute("aria-controls"));if(p)p.hidden=!on;});
    if(focus)tab.focus();
  }
  tabs.forEach(function(t,i){
    t.addEventListener("click",function(){select(t,false);});
    t.addEventListener("keydown",function(e){
      var j=e.key==="ArrowRight"?(i+1)%tabs.length:e.key==="ArrowLeft"?(i-1+tabs.length)%tabs.length:e.key==="Home"?0:e.key==="End"?tabs.length-1:-1;
      if(j>=0){e.preventDefault();select(tabs[j],true);}
    });
  });
  var resetBtn=host.querySelector("[data-demo-reset]");
  if(resetBtn)resetBtn.addEventListener("click",function(){state=createState();ui={schoolView:"dashboard",contact:null,classId:null,parentView:"home",chat:[]};renderAll();say("The demo is back to the sample school.");});
  function renderAll(){renderSchool();renderParent();renderHon();}
  host.classList.add("ready");
  renderAll();
  if(tabs.length){var start=tabs.filter(function(t){return "#"+t.getAttribute("aria-controls")===location.hash;})[0]||tabs[0];select(start,false);}
})(typeof window!=="undefined"?window:globalThis);
