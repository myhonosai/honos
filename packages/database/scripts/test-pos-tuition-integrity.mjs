/** 0803 POS tuition at the register and assigning a contact to a receipt. Real signed HON sessions -> Nest/guard -> fixed runtime SQL -> marked disposable PostgreSQL (Champions Club fixture). */
import assert from 'node:assert/strict';
import {randomUUID as K,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {request} from 'node:http';
import pg from 'pg';
import {membershipFixtureQuery} from './membership-activation-test-support.mjs';
const owner=new URL(process.env.DATABASE_URL??''),runtime=new URL(process.env.HON_RUNTIME_DATABASE_URL??'');
for(const [u,user]of [[owner,'hon_champions_owner'],[runtime,'hon_champions_runtime']]){
 assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'localhost');assert.equal(u.port,'5432');assert.equal(u.pathname,'/hon_champions_validation');assert.equal(u.username,user);assert(u.password);assert.equal(u.search,'');assert.equal(u.hash,'');
}
for(const key of Object.keys(process.env))assert(!/^(?:PG[A-Z_]*|STRIPE.*|SQUARE.*|TWILIO.*|ZERNIO.*|OPENAI.*|ANTHROPIC.*|SUPABASE.*|AWS.*|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER).*)$/i.test(key));
const require=createRequire(new URL('../../../apps/api/package.json',import.meta.url));require('reflect-metadata');
const {Test}=require('@nestjs/testing'),{issueSession,HON_SESSION_COOKIE}=require('@hon/auth');
const {RuntimeDatabaseService}=require('./dist/foundation/runtime-database.service.js');
const {HonIdentityService}=require('./dist/foundation/hon-identity.service.js');
const {SchoolPosService}=require('./dist/pos/school-pos.service.js');
const {SchoolPosController,SchoolPosHumanGuard}=require('./dist/pos/school-pos.controller.js');
const {POS_HUMAN_COMMAND}=require('@hon/contracts');
const admin=new pg.Client({connectionString:owner.toString(),ssl:false}),restricted=new pg.Client({connectionString:runtime.toString(),ssl:false});
const database=new RuntimeDatabaseService();let app,groups=0,origin;
const session={mode:'OIDC',audience:'pos-tuition-disposable',secret:randomBytes(32).toString('hex'),emitVerifiedEmail:true};
Object.assign(process.env,{HON_AUTH_MODE:session.mode,HON_SESSION_AUDIENCE:session.audience,HON_SESSION_JWT_SECRET:session.secret});
const pass=name=>console.log('PASS POS TUITION '+(++groups)+' '+name);
const q=async(sql,args=[])=>(await admin.query(sql,args)).rows;
const person=label=>({externalSubject:'oidc:pos-tuition:'+label+':'+K(),email:label+'-'+K()+'@example.invalid',emailVerified:true});
async function send(path,{identity,body,key=K(),method='POST',command=POS_HUMAN_COMMAND}={}){
 const cookie=identity?HON_SESSION_COOKIE+'='+issueSession(identity,session,Math.floor(Date.now()/1000)):undefined;
 return new Promise((resolve,reject)=>{const req=request(origin+'/v1/'+path,{method,headers:{...(cookie?{cookie}:{}),origin,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty',...(method==='POST'?{'content-type':'application/json','x-hon-human-command':command,...(key?{'idempotency-key':key}:{})}:{})}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(text||'{}'),headers:res.headers}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
}
const ok=r=>{assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.headers['cache-control'],'private, no-store');return r.body.data;};
const tables=['pos_tuition_payments','pos_sales','pos_settings','invoice_payment_records','invoices','audit_events','outbox_events'];
const counts=async()=>{const o={};for(const t of tables)o[t]=(await q('SELECT count(*) n FROM hon.'+t))[0].n;return o;};
const versions=async()=>(await q('SELECT coalesce(sum(version),0)::text v FROM hon.invoices'))[0].v;
async function denied(work,status,code){
 const before=await counts(),v=await versions();const r=await work();
 assert.equal(r.status,status,JSON.stringify(r.body));if(code)assert.equal(r.body.code,code,JSON.stringify(r.body));
 const after=await counts();for(const t of tables)assert.equal(after[t],before[t],t);assert.equal(await versions(),v);
 assert(!('data' in r.body));assert.equal(r.headers['cache-control'],'private, no-store');assert(!JSON.stringify(r.body).match(/SQLSTATE|SELECT |external_subject|hon\./));return r;
}
async function human(identity,label){
 const user=K(),principal=K();
 await q("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)",[user,identity.externalSubject,identity.email,label]);
 await q("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)",[principal,user,label]);
 return principal;
}
async function customRole(o,code,perms){
 const id=(await q("INSERT INTO hon.roles(organization_id,management_school_id,code,name) VALUES($1,$2,$3,$4) RETURNING id",[o.organizationId,o.schoolId,code,code.replace('CUSTOM_','')]))[0].id;
 for(const p of perms)await q('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)',[id,o.organizationId,p]);
 return id;
}
const grant=async(o,principal,role)=>(await q('INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval \'1 minute\') RETURNING id',[o.organizationId,o.schoolId,principal,role]))[0].id;
const addPerson=async(o,given,family)=>(await q('INSERT INTO hon.people(organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4) RETURNING id',[o.organizationId,o.schoolId,given,family]))[0].id;
const account=async(o,payer)=>(await q("INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id,currency) VALUES($1,$2,$3,'USD') RETURNING id",[o.organizationId,o.schoolId,payer]))[0].id;
const invoice=async(o,acct,total,{membership=null,status='ISSUED',currency='USD',due="clock_timestamp()-interval '2 days'"}={})=>
 (await q(`INSERT INTO hon.invoices(organization_id,school_id,billing_account_id,membership_id,status,currency,subtotal_minor,total_minor,due_at) VALUES($1,$2,$3,$4,$5,$6,$7,$7,${due}) RETURNING id`,[o.organizationId,o.schoolId,acct,membership,status,currency,total]))[0].id;
const due=(identity,s,p)=>send('school/schools/'+s+'/pos/tuition/'+p,{identity,method:'GET'});
const receipts=(identity,s,f,t)=>send('school/schools/'+s+'/pos/tuition-payments/'+f+'/'+t,{identity,method:'GET'});
const pay=(identity,b,o={})=>send('school/pos/tuition-payments',{identity,body:b,...o});
const assign=(identity,b,o={})=>send('school/pos/assign',{identity,body:b,...o});
const sell=(identity,b,o={})=>send('school/pos/sales',{identity,body:b,...o});
const payBody=(schoolId,personId,invoiceId,o={})=>({schoolId,personId,invoiceId,expectedInvoiceVersion:1,amountMinor:1000,currency:'USD',method:'CASH',reference:null,note:null,...o});

try{
 await Promise.all([admin.connect(),restricted.connect()]);
 assert.equal((await q("SELECT shobj_description(oid,'pg_database') m FROM pg_database WHERE datname=current_database()"))[0].m,'HON disposable Champions Club validation');
 // 1. Runtime ACL: the receipt table is private; four entry points; helpers owner-only; request operations widened.
 for(const p of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal((await q('SELECT has_table_privilege($1,$2,$3) ok',[runtime.username,'hon.pos_tuition_payments',p]))[0].ok,false,p);
 assert.deepEqual((await q("SELECT relrowsecurity r,relforcerowsecurity f,(SELECT count(*) FROM pg_policy WHERE polrelid=c.oid)::int n FROM pg_class c WHERE oid='hon.pos_tuition_payments'::regclass"))[0],{r:true,f:true,n:0});
 const entries=['read_pos_tuition','read_pos_tuition_payments','record_pos_tuition_payment','assign_pos_sale_person'];
 const fns=await q("SELECT p.oid,p.proname,p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND (p.proname LIKE 'pos\\_tuition\\_%' OR p.proname='guard_pos_tuition_payment' OR p.proname=ANY($1))",[entries]);
 assert.equal(fns.length,10); // 4 entry points, 5 helpers (pos_tuition_actor included), the guard
 for(const f of fns){assert.equal((await q("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[runtime.username,f.oid]))[0].ok,entries.includes(f.proname),f.proname);
  assert.equal(f.prosecdef,entries.includes(f.proname),f.proname);assert.equal((await q("SELECT has_function_privilege('public',$1,'EXECUTE') ok",[f.oid]))[0].ok,false,f.proname);}
 await assert.rejects(()=>restricted.query('SELECT * FROM hon.pos_tuition_payments'),e=>e.code==='42501');
 assert.match((await q("SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid='hon.pos_requests'::regclass AND conname='pos_requests_operation_check'"))[0].d,/'tuition'.*'assign'/);
 pass('the tuition receipt table is forced-RLS private; the runtime executes only the four entry points; helpers are owner-only');

 // Fixture: school A (cashier pos.sell + a separate billing.invoice.payment.record grant, seller with pos.sell only, staff without POS),
 // school B (manager); payer Pat, member Mina (Pat's account), stranger Sam.
 const hq={subject:'pos-tuition-hq-'+K()};const hqPrincipal=await human({externalSubject:hq.subject,email:K()+'@example.invalid'},'POS tuition HQ');
 await q("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER',ARRAY['hq.onboarding.manage'],clock_timestamp()-interval '2 days')",[hqPrincipal]);
 const provision=async()=>(await q("SELECT organization_id AS \"organizationId\",school_id AS \"schoolId\" FROM hon.provision_school_from_hq($1,'POS tuition synthetic','POS tuition synthetic','POS tuition school',$2,'America/Los_Angeles','COMPLETE',$3,$3,$4,$4)",[hq.subject,'post-'+K(),K(),K()]))[0];
 const A=await provision(),B=await provision();
 for(const o of [A,B])await q("UPDATE hon.organization_entitlements SET status='ACTIVE',effective_from=clock_timestamp()-interval '1 day',effective_until=NULL WHERE organization_id=$1",[o.organizationId]);
 const cashier=person('cashier'),cashierPrincipal=await human(cashier,'Cashier');const cashierGrant=await grant(A,cashierPrincipal,await customRole(A,'CUSTOM_POS_SELL',['school.view','pos.sell']));
 const payRole=await customRole(A,'CUSTOM_PAYMENT_RECORD',['billing.invoice.payment.record']);const payGrant=await grant(A,cashierPrincipal,payRole);
 const seller=person('seller');await grant(A,await human(seller,'Seller'),await customRole(A,'CUSTOM_POS_SELL_ONLY',['school.view','pos.sell']));
 const billing=person('billing');await grant(A,await human(billing,'Billing'),payRole); // payment.record without POS
 const staff=person('staff');await grant(A,await human(staff,'Staff'),await customRole(A,'CUSTOM_PEOPLE',['school.view','people.read']));
 const managerB=person('manager-b');await grant(B,await human(managerB,'Manager B'),await customRole(B,'CUSTOM_POS_MANAGE',['school.view','pos.manage','billing.invoice.payment.record']));
 const pat=await addPerson(A,'Pat','Lee'),mina=await addPerson(A,'Mina','Lee'),sam=await addPerson(A,'Sam','Stone'),bob=await addPerson(B,'Bob','Other');
 const patAcct=await account(A,pat),samAcct=await account(A,sam),bobAcct=await account(B,bob);
 const minaMembership=K();
 await membershipFixtureQuery(admin,"INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at) VALUES($1,$2,$3,$4,$5,'FIXTURE','ACTIVE',clock_timestamp()-interval '30 days',clock_timestamp()+interval '300 days')",[minaMembership,A.organizationId,A.schoolId,patAcct,mina]);
 const tuitionBill=await invoice(A,patAcct,10000,{membership:minaMembership});
 const gearBill=await invoice(A,patAcct,5000,{due:"clock_timestamp()+interval '5 days'"});
 const draftBill=await invoice(A,patAcct,3000,{status:'DRAFT'});
 const samBill=await invoice(A,samAcct,2000);
 const cadBill=await invoice(A,patAcct,700,{currency:'CAD',due:"clock_timestamp()+interval '9 days'"});
 const bobBill=await invoice(B,bobAcct,4000);
 const module=await Test.createTestingModule({controllers:[SchoolPosController],providers:[SchoolPosService,SchoolPosHumanGuard,HonIdentityService,{provide:RuntimeDatabaseService,useValue:database}]}).compile();
 app=module.createNestApplication({logger:false});app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');origin=await app.getUrl();process.env.HON_PUBLIC_ORIGIN=origin;

 // 2. One contact's open bills: payer sees both, member sees the membership bill only; DRAFT and others' bills never.
 const patDue=ok(await due(cashier,A.schoolId,pat));
 assert.equal(patDue.personId,pat);assert.equal(patDue.name,'Pat Lee');
 assert.deepEqual(patDue.bills.map(b=>b.invoiceId),[tuitionBill,gearBill,cadBill]);
 assert.deepEqual({...patDue.bills[0],dueAt:'x'},{invoiceId:tuitionBill,billingAccountId:patAcct,membershipId:minaMembership,payerName:'Pat Lee',status:'ISSUED',version:1,currency:'USD',
  totalMinor:10000,paidMinor:0,balanceMinor:10000,dueAt:'x',overdue:true,forName:'Mina Lee',cardPaymentOpen:false});
 assert.equal(patDue.bills[1].forName,null);assert.equal(patDue.bills[1].overdue,false);
 assert.deepEqual(ok(await due(cashier,A.schoolId,mina)).bills.map(b=>b.invoiceId),[tuitionBill]);
 assert.deepEqual(ok(await due(cashier,A.schoolId,sam)).bills.map(b=>b.invoiceId),[samBill]);
 // pos.sell alone (non-sensitive) never shows bills; neither does payment.record without POS (P2 on #881).
 for(const who of [staff,managerB,seller,billing])await denied(()=>due(who,A.schoolId,pat),403,'POS_FORBIDDEN');
 await denied(()=>due(cashier,A.schoolId,bob),404,'POS_NOT_FOUND');
 await denied(()=>due(managerB,B.schoolId,pat),404,'POS_NOT_FOUND');
 await denied(()=>due(cashier,A.schoolId,'not-a-uuid'),400,'POS_INVALID');
 pass('the register lists only a contact\'s own open bills (payer or member), oldest due first, with who each is for; other schools, other contacts and non-POS staff see nothing');

 // 3. Record a part payment: one 0240 record, the bill version moves, a POS receipt number, the Billing event, exact replay.
 const before=await counts();const key=K();
 const r1=ok(await pay(cashier,payBody(A.schoolId,pat,tuitionBill,{amountMinor:4000}),{key}));
 assert.equal(r1.replayed,false);assert.match(r1.payment.receiptNumber,/^POS-\d{8}-0001$/);
 assert.deepEqual({...r1.payment,paymentId:'x',receiptNumber:'x',paidAt:'x',localDate:'x'},{paymentId:'x',receiptNumber:'x',paidAt:'x',localDate:'x',invoiceId:tuitionBill,
  customer:{personId:pat,name:'Pat Lee'},currency:'USD',amountMinor:4000,method:'CASH',reference:null,voided:false,takenBy:'Cashier'});
 assert.deepEqual({status:r1.bill.status,version:r1.bill.version,paid:r1.bill.paidMinor,balance:r1.bill.balanceMinor},{status:'ISSUED',version:2,paid:4000,balance:6000});
 const rec=(await q("SELECT r.method,r.amount_minor,r.received_on=(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date today,r.actor_principal_id=$2 mine,r.voided_at IS NULL live FROM hon.invoice_payment_records r WHERE r.invoice_id=$1",[tuitionBill,cashierPrincipal]));
 assert.deepEqual(rec,[{method:'CASH',amount_minor:4000,today:true,mine:true,live:true}]);
 const after=await counts();
 assert.deepEqual([after.pos_tuition_payments-before.pos_tuition_payments,after.invoice_payment_records-before.invoice_payment_records,after.audit_events-before.audit_events,after.outbox_events-before.outbox_events,after.pos_sales-before.pos_sales],[1,1,1,2,0]);
 assert.deepEqual((await q("SELECT event_type FROM hon.outbox_events WHERE aggregate_id=$1 ORDER BY event_type",[tuitionBill])).map(r=>r.event_type),['billing.invoice.payment_recorded']);
 assert.deepEqual((await q("SELECT action_code,entity_type FROM hon.audit_events WHERE entity_id=$1",[r1.payment.paymentId])),[{action_code:'pos.tuition.recorded',entity_type:'POS_TUITION_PAYMENT'}]);
 const replay=ok(await pay(cashier,payBody(A.schoolId,pat,tuitionBill,{amountMinor:4000}),{key}));
 assert.equal(replay.replayed,true);assert.equal(replay.payment.paymentId,r1.payment.paymentId);
 assert.deepEqual(await counts(),after);
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,tuitionBill,{amountMinor:4001}),{key}),409,'POS_KEY_REUSED');
 pass('a part payment writes one 0240 record, moves the bill version, numbers a POS receipt and emits the Billing event; exact replay and key reuse');

 // 4. Refusals write nothing.
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,tuitionBill,{amountMinor:100})),409,'POS_BILL_CHANGED'); // stale version 1
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2,amountMinor:6001})),400,'POS_TUITION_TOO_MUCH');
 await denied(()=>pay(cashier,payBody(A.schoolId,sam,tuitionBill,{expectedInvoiceVersion:2})),404,'POS_NOT_FOUND'); // not Sam's bill
 await denied(()=>pay(cashier,payBody(A.schoolId,bob,tuitionBill,{expectedInvoiceVersion:2})),404,'POS_NOT_FOUND'); // other school's contact
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,bobBill)),404,'POS_NOT_FOUND');
 await denied(()=>pay(managerB,payBody(B.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2})),404,'POS_NOT_FOUND');
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,draftBill)),409,'POS_BILL_CHANGED');
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,cadBill)),400,'POS_INVALID'); // currency must match the bill
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2,method:'BANK_TRANSFER'})),400,'POS_INVALID');
 await denied(()=>pay(cashier,{...payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2}),extra:1}),400,'POS_INVALID');
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2,amountMinor:0})),400,'POS_INVALID');
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2}),{key:null}),400,'POS_INVALID');
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2}),{command:'school-person-photo'}),403,'HUMAN_UI_REQUIRED');
 for(const who of [staff,managerB,seller,billing])await denied(()=>pay(who,payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2})),403,'POS_FORBIDDEN');
 // The database refuses the same shapes when called directly by the runtime.
 await assert.rejects(()=>restricted.query("SELECT hon.record_pos_tuition_payment($1,$2::jsonb,$3::uuid)",[cashier.externalSubject,JSON.stringify({...payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2}),reference:' x'}),K()]),e=>e.message==='POS_INVALID');
 pass('stale or wrong bills, too much, another contact or school, a draft, another currency, bad shapes, non-human transport and non-POS staff are refused and write nothing');

 // 5. A card payment in progress holds the bill (0337 autopay lock is read before any write).
 {const [c]=await q("SELECT count(*) n FROM pg_proc WHERE proname='school_pay_invoice_charge_open'");assert.equal(c.n,'1');
  await q("ALTER FUNCTION hon.school_pay_invoice_charge_open(uuid) RENAME TO school_pay_invoice_charge_open_real");
  try{await q("CREATE FUNCTION hon.school_pay_invoice_charge_open(invoice uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$ SELECT invoice=$1::uuid $$".replace('$1::uuid',"'"+gearBill+"'::uuid"));
   assert.equal(ok(await due(cashier,A.schoolId,pat)).bills.find(b=>b.invoiceId===gearBill).cardPaymentOpen,true);
   await denied(()=>pay(cashier,payBody(A.schoolId,pat,gearBill)),409,'POS_BILL_CARD_PAYMENT_OPEN');}
  finally{await q("DROP FUNCTION IF EXISTS hon.school_pay_invoice_charge_open(uuid)");await q("ALTER FUNCTION hon.school_pay_invoice_charge_open_real(uuid) RENAME TO school_pay_invoice_charge_open");}}
 assert.equal(ok(await due(cashier,A.schoolId,pat)).bills.find(b=>b.invoiceId===gearBill).cardPaymentOpen,false);
 pass('a bill with a card payment in progress shows as held and cannot take a desk payment');

 // 6. Pay the rest: the bill is PAID and leaves the register; receipts share the register counter.
 const r2=ok(await pay(cashier,payBody(A.schoolId,pat,tuitionBill,{expectedInvoiceVersion:2,amountMinor:6000,method:'CHECK',reference:'Check 1042',note:'Paid at desk'})));
 assert.match(r2.payment.receiptNumber,/^POS-\d{8}-0002$/);assert.equal(r2.payment.reference,'Check 1042');
 assert.deepEqual({status:r2.bill.status,version:r2.bill.version,paid:r2.bill.paidMinor,balance:r2.bill.balanceMinor},{status:'PAID',version:3,paid:10000,balance:0});
 assert.equal((await q('SELECT status::text s FROM hon.invoices WHERE id=$1',[tuitionBill]))[0].s,'PAID');
 assert.deepEqual(ok(await due(cashier,A.schoolId,pat)).bills.map(b=>b.invoiceId),[gearBill,cadBill]);
 assert.deepEqual(ok(await due(cashier,A.schoolId,mina)).bills,[]);
 const walkIn=ok(await sell(cashier,{schoolId:A.schoolId,personId:null,walkInName:'Jo at the desk',lines:[{description:'Water',unitPriceMinor:200,quantity:1}],discount:null,method:'CASH',reference:null,note:null,expectedTotalMinor:200})).sale;
 assert.match(walkIn.receiptNumber,/^POS-\d{8}-0003$/);
 pass('the rest of the bill marks it PAID and it leaves the register; tuition and item receipts share one counter');

 // 7. Receipts read; a void in Billing shows on the receipt; the receipt row never changes.
 const today=r1.payment.localDate;
 const list=ok(await receipts(cashier,A.schoolId,today,today));
 assert.deepEqual(list.payments.map(p=>p.paymentId),[r2.payment.paymentId,r1.payment.paymentId]);
 assert.deepEqual(ok(await receipts(managerB,B.schoolId,today,today)).payments,[]);
 for(const who of [staff,seller,billing])await denied(()=>receipts(who,A.schoolId,today,today),403,'POS_FORBIDDEN');
 await denied(()=>receipts(cashier,A.schoolId,'2026-01-01','2027-12-31'),400,'POS_INVALID');
 await q("UPDATE hon.invoice_payment_records SET voided_at=clock_timestamp(),voided_by_principal_id=$2,void_reason='Bounced check' WHERE id=(SELECT payment_record_id FROM hon.pos_tuition_payments WHERE id=$1)",[r2.payment.paymentId,cashierPrincipal]);
 assert.equal(ok(await receipts(cashier,A.schoolId,today,today)).payments[0].voided,true);
 for(const sql of ["UPDATE hon.pos_tuition_payments SET amount_minor=1 WHERE id=$1","DELETE FROM hon.pos_tuition_payments WHERE id=$1"])
  await assert.rejects(()=>q(sql,[r1.payment.paymentId]),e=>e.message==='POS_EVIDENCE_IMMUTABLE');
 await assert.rejects(()=>q('TRUNCATE hon.pos_tuition_payments CASCADE'),e=>e.message==='POS_EVIDENCE_IMMUTABLE');
 pass('receipts list newest first per school; a void in Billing reads as voided; receipt rows cannot be changed, deleted or truncated');

 // 8. Assign a contact to a walk-in receipt, once.
 const aKey=K();
 const as1=ok(await assign(cashier,{schoolId:A.schoolId,saleId:walkIn.saleId,personId:sam},{key:aKey}));
 assert.deepEqual(as1.sale.customer,{personId:sam,name:'Sam Stone'});assert.equal(as1.replayed,false);
 assert.equal(as1.sale.totalMinor,200);assert.equal(as1.sale.receiptNumber,walkIn.receiptNumber);
 assert.deepEqual((await q("SELECT prior_state,next_state FROM hon.audit_events WHERE action_code='pos.sale.assigned' AND entity_id=$1",[walkIn.saleId])),
  [{prior_state:{saleId:walkIn.saleId,personId:null,hadWalkInName:true},next_state:{saleId:walkIn.saleId,receiptNumber:walkIn.receiptNumber,personId:sam}}]);
 assert.equal(ok(await assign(cashier,{schoolId:A.schoolId,saleId:walkIn.saleId,personId:sam},{key:aKey})).replayed,true);
 await denied(()=>assign(cashier,{schoolId:A.schoolId,saleId:walkIn.saleId,personId:pat}),409,'POS_SALE_ALREADY_ASSIGNED');
 const named=ok(await sell(cashier,{schoolId:A.schoolId,personId:mina,walkInName:null,lines:[{description:'Patch',unitPriceMinor:500,quantity:1}],discount:null,method:'CASH',reference:null,note:null,expectedTotalMinor:500})).sale;
 await denied(()=>assign(cashier,{schoolId:A.schoolId,saleId:named.saleId,personId:pat}),409,'POS_SALE_ALREADY_ASSIGNED');
 const noName=ok(await sell(cashier,{schoolId:A.schoolId,personId:null,walkInName:null,lines:[{description:'Snack',unitPriceMinor:300,quantity:1}],discount:null,method:'CASH',reference:null,note:null,expectedTotalMinor:300})).sale;
 await denied(()=>assign(cashier,{schoolId:A.schoolId,saleId:noName.saleId,personId:bob}),404,'POS_NOT_FOUND');
 await denied(()=>assign(managerB,{schoolId:B.schoolId,saleId:noName.saleId,personId:bob}),404,'POS_NOT_FOUND');
 await denied(()=>assign(staff,{schoolId:A.schoolId,saleId:noName.saleId,personId:pat}),403,'POS_FORBIDDEN');
 await denied(()=>assign(cashier,{schoolId:A.schoolId,saleId:noName.saleId,personId:pat,walkInName:null}),400,'POS_INVALID');
 // Assign needs only POS authority: a seller with pos.sell alone may do it.
 assert.deepEqual(ok(await assign(seller,{schoolId:A.schoolId,saleId:noName.saleId,personId:pat})).sale.customer,{personId:pat,name:'Pat Lee'});
 // The evidence guard allows only that one change: not with another column, not twice, not back to no one.
 const other=ok(await sell(cashier,{schoolId:A.schoolId,personId:null,walkInName:'Kim',lines:[{description:'Tape',unitPriceMinor:100,quantity:1}],discount:null,method:'CASH',reference:null,note:null,expectedTotalMinor:100})).sale;
 for(const [sql,args] of [["UPDATE hon.pos_sales SET person_id=$2,walk_in_name=NULL,note='x' WHERE id=$1",[other.saleId,pat]],["UPDATE hon.pos_sales SET person_id=$2 WHERE id=$1",[other.saleId,pat]],
  ["UPDATE hon.pos_sales SET person_id=$2 WHERE id=$1",[walkIn.saleId,pat]],["UPDATE hon.pos_sales SET person_id=NULL,walk_in_name='x' WHERE id=$1",[walkIn.saleId]]])
  await assert.rejects(()=>q(sql,args),e=>/POS_EVIDENCE_IMMUTABLE|pos_sales_check/.test(e.message+(e.constraint??'')),sql);
 pass('a receipt with no contact gets one contact once (audit keeps no walk-in name); assigned receipts, other schools\' contacts and non-POS staff are refused; the guard allows only that change');

 // 9. Paid access and live authority.
 await q("UPDATE hon.organization_entitlements SET status='SUSPENDED' WHERE organization_id=$1",[A.organizationId]);
 await denied(()=>due(cashier,A.schoolId,pat),403,'POS_FORBIDDEN');
 await denied(()=>pay(cashier,payBody(A.schoolId,pat,gearBill)),403,'POS_FORBIDDEN');
 await q("UPDATE hon.organization_entitlements SET status='ACTIVE' WHERE organization_id=$1",[A.organizationId]);
 {const blocker=new pg.Client({connectionString:owner.toString(),ssl:false});await blocker.connect();
  try{await blocker.query('BEGIN');await blocker.query('SELECT 1 FROM hon.pos_settings WHERE school_id=$1 FOR UPDATE',[A.schoolId]);
   const c=await counts();const pending=pay(cashier,payBody(A.schoolId,pat,gearBill));
   for(let i=0;i<300;i++){if((await q("SELECT count(*) n FROM pg_locks WHERE locktype='transactionid' AND NOT granted"))[0].n!=='0')break;await new Promise(r=>setTimeout(r,10));}
   await q("UPDATE hon.principal_role_grants SET revoked_at=clock_timestamp(),revoked_by_principal_id=principal_id WHERE id=$1",[payGrant]);
   await blocker.query('ROLLBACK');const res=await pending;assert.equal(res.status,403,JSON.stringify(res.body));
   const a2=await counts();assert.deepEqual(a2,c);}
  finally{await blocker.end();}}
 // POS authority itself revoked while waiting (payment.record given back first) also commits nothing.
 await grant(A,cashierPrincipal,payRole);
 {const blocker=new pg.Client({connectionString:owner.toString(),ssl:false});await blocker.connect();
  try{await blocker.query('BEGIN');await blocker.query('SELECT 1 FROM hon.pos_settings WHERE school_id=$1 FOR UPDATE',[A.schoolId]);
   const c=await counts();const pending=pay(cashier,payBody(A.schoolId,pat,gearBill));
   for(let i=0;i<300;i++){if((await q("SELECT count(*) n FROM pg_locks WHERE locktype='transactionid' AND NOT granted"))[0].n!=='0')break;await new Promise(r=>setTimeout(r,10));}
   await q("UPDATE hon.principal_role_grants SET revoked_at=clock_timestamp(),revoked_by_principal_id=principal_id WHERE id=$1",[cashierGrant]);
   await blocker.query('ROLLBACK');const res=await pending;assert.equal(res.status,403,JSON.stringify(res.body));
   const a2=await counts();assert.deepEqual(a2,c);}
  finally{await blocker.end();}}
 pass('suspended paid access refuses; a payment-record or POS grant revoked while the payment waited commits nothing');
 // The shared fixture is also read by the HQ needing-attention list (at most 200 schools with signals): archive this proof's two
 // synthetic schools so they never push other proofs' schools off that list.
 await q("UPDATE hon.schools SET status='ARCHIVED' WHERE id=ANY($1::uuid[])",[[A.schoolId,B.schoolId]]);
 console.log('POS tuition proof (0803): '+groups+' groups passed');
}finally{
 await app?.close();
 await Promise.allSettled([admin.end(),restricted.end()]);
}
