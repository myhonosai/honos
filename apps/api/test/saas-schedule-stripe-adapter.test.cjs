const {test}=require('node:test'),assert=require('node:assert/strict'),{createHmac,randomUUID:K}=require('node:crypto');
const c=require('@hon/contracts');
const {StripeScheduleTestAdapter,StripeScheduleLiveAdapter,SchedulePaymentsConfigurationError,scheduleProviderFromEnvironment}=require('../dist/payments/stripe-schedule-test-adapter.js');
const {scheduleEvidenceDigest,pgJsonbText}=require('../dist/payments/stripe-schedule-evidence.js');
const {SaasScheduleBillingService}=require('../dist/saas-pricing/saas-schedule-billing.service.js');

// B0 P2: Stripe TEST schedule adapter and webhook route. Deterministic in-memory transport: no network, no database.
const SECRET='whsec_fixtureSecretForTestsOnly0123456789',KEY='sk_test_fixtureKeyForTestsOnly0123456789',NOW=1_900_000_000;
const sign=(body,t=NOW)=>`t=${t},v1=${createHmac('sha256',SECRET).update(`${t}.${body}`).digest('hex')}`;
function sim(routes){const calls=[];return {calls,transport:async(url,init)=>{const u=new URL(url),key=`${init.method} ${u.pathname}`;calls.push({key,query:u.searchParams,body:new URLSearchParams(init.body??''),idem:init.headers['Idempotency-Key']??null,version:init.headers['Stripe-Version']});
  const h=routes[key];if(!h)return new Response('{}',{status:404});const r=h({query:u.searchParams,body:new URLSearchParams(init.body??'')});return new Response(JSON.stringify(r),{status:200,headers:{'content-type':'application/json'}});}};}
const adapter=s=>new StripeScheduleTestAdapter({secretKey:KEY,webhookSecret:SECRET,transport:s.transport,now:()=>NOW*1000});
const reqs=(interval='MONTHLY')=>({generationId:K(),generationDigest:'a'.repeat(64),organizationId:K(),schoolId:K(),acceptanceId:K(),acceptanceDigest:'b'.repeat(64),scheduleDigest:'c'.repeat(64),offerId:K(),renewalOfferId:K(),offerSetId:K(),offerSetVersion:1,acceptedOfferDigest:'d'.repeat(64),disclosureVersion:'v1',disclosureText:'A complete immutable test disclosure.',termsReference:'SCHEDULE_TERMS_V1',refundTerms:{termsReference:'SCHEDULE_TERMS_V1',windowDays:30},cancellationTerms:{termsReference:'SCHEDULE_TERMS_V1',timing:interval==='ONE_TIME'?null:'END_OF_PAID_PERIOD'},lockedPriceMinor:interval==='ONE_TIME'?209700:24900,currency:'USD',billingInterval:interval,priceRule:interval==='ONE_TIME'?'ONE_TIME_PURCHASE':'LOCKED_WHILE_SUBSCRIBED',periodCountingRule:'DISTINCT_VERIFIED_PAID_PERIODS',automaticCalendarTransition:false,automaticCollectionEnabled:false});
const binding=(interval='MONTHLY',status='PENDING_PROVIDER_BINDING')=>{const r=reqs(interval),bound=status!=='PENDING_PROVIDER_BINDING',one=interval==='ONE_TIME';return {bindingId:K(),bindingKey:K(),generationId:r.generationId,generationDigest:r.generationDigest,organizationId:r.organizationId,schoolId:r.schoolId,requirements:r,provider:'STRIPE',mode:'TEST',status,statusReason:bound?'BINDING_OBSERVED_TEST_ONLY':'BINDING_REQUESTED',version:bound?2:1,providerAccountReference:bound?'cus_A1':null,providerSubscriptionReference:bound?(one?'pi_P1':'sub_S1'):null,providerScheduleReference:bound?(one?'pi_P1':'sub_sched_C1'):null,requirementsDigest:'e'.repeat(64),qualifyingPaidPeriodCount:0,unresolvedReconciliation:false,accessDecidedSeparately:true,checkoutAvailable:false,billingEnabled:false,createdAt:'2031-01-01T00:00:00.000Z',boundAt:bound?'2031-01-01T00:00:01.000Z':null,activatedAt:null,terminalAt:null};};
const event=(type,object,extra={})=>({id:'evt_'+K().replace(/-/g,''),object:'event',type,livemode:false,api_version:'2024-06-20',created:NOW-5,data:{object},...extra});

test('B0 P2: selected only by the flag plus both TEST credentials; live keys are refused',()=>{
  assert.equal(scheduleProviderFromEnvironment({STRIPE_TEST_SECRET_KEY:KEY,STRIPE_TEST_WEBHOOK_SECRET:SECRET}),null);
  assert.equal(scheduleProviderFromEnvironment({HON_SAAS_SCHEDULE_STRIPE_TEST:'1',STRIPE_TEST_SECRET_KEY:KEY}),null);
  assert.equal(scheduleProviderFromEnvironment({HON_SAAS_SCHEDULE_STRIPE_TEST:'true',STRIPE_TEST_SECRET_KEY:KEY,STRIPE_TEST_WEBHOOK_SECRET:SECRET}),null);
  assert.equal(scheduleProviderFromEnvironment({HON_SAAS_SCHEDULE_STRIPE_TEST:'1',STRIPE_TEST_SECRET_KEY:KEY,STRIPE_TEST_WEBHOOK_SECRET:SECRET}).identity,'STRIPE_TEST');
  assert.throws(()=>scheduleProviderFromEnvironment({HON_SAAS_SCHEDULE_STRIPE_TEST:'1',STRIPE_TEST_SECRET_KEY:'sk_live_abcdefghijk12345',STRIPE_TEST_WEBHOOK_SECRET:SECRET}),e=>e.reason==='LIVE_MODE_REFUSED');
});

test('B0 P2: evidence digest equals hon.saas_hon_os_digest (PostgreSQL jsonb text)',()=>{
  // Expected value computed by PostgreSQL 16: encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex').
  assert.equal(pgJsonbText({bb:1,a:{z:null,y:'x'},ccc:[1,'q']}),'{"a": {"y": "x", "z": null}, "bb": 1, "ccc": [1, "q"]}');
  const p={provider:'STRIPE',mode:'TEST',eventId:'evt_1Ab',eventType:'invoice.paid',bindingId:'0f8fad5b-d9cb-469f-a165-70867728950e',accountReference:'cus_A',subscriptionReference:'sub_B',scheduleReference:'sub_sched_C',currency:'USD',occurredAt:'2031-01-01T00:00:00.000Z',invoiceReference:'in_X',relatedInvoiceReference:null,coveredPeriod:{startsAt:'2031-01-01T00:00:00.000Z',endsAt:'2031-02-01T00:00:00.000Z'},amountMinor:24900,x:'a"b\\c\n\u0001é/'};
  assert.equal(scheduleEvidenceDigest(p),'21c228d5fd6fa5239dd3fc3809e3b099f3d331fffabf17e2c5a12c73671e247e');
});

test('B0 P2: openCheckout opens one card-only hosted page per binding; a replay never sells a paid binding twice',async()=>{
  const b=binding();let created=0;
  const s=sim({'POST /v1/checkout/sessions':({body})=>{created++;return {id:'cs_test_A1',object:'checkout.session',livemode:false,status:'open',url:'https://checkout.stripe.com/c/pay/cs_test_A1',client_reference_id:body.get('client_reference_id'),metadata:{honBindingId:body.get('metadata[honBindingId]')}};},
    'GET /v1/subscriptions/search':({query})=>({data:query.get('query').includes(b.bindingId)?[{id:'sub_S1',metadata:{honBindingId:b.bindingId}}]:[]})});
  const a=adapter(s),req={bindingId:b.bindingId,bindingKey:b.bindingKey,requirementsDigest:b.requirementsDigest,requirements:b.requirements,amountMinor:24900,productName:'HON OS (monthly)',successUrl:'https://hon.example/staff/subscription?result=success',cancelUrl:'https://hon.example/staff/subscription?result=cancelled'};
  const o=await a.openCheckout({...req,reopen:false});
  assert.deepEqual(o,{outcome:'OPENED',bindingId:b.bindingId,sessionReference:'cs_test_A1',checkoutUrl:'https://checkout.stripe.com/c/pay/cs_test_A1'});
  const call=s.calls[0];assert.equal(call.idem,'hon-schedule-checkout-'+b.bindingKey);assert.equal(call.version,'2024-06-20');
  assert.equal(call.body.get('mode'),'subscription');assert.equal(call.body.get('payment_method_types[0]'),'card');assert.equal(call.body.get('line_items[0][price_data][unit_amount]'),'24900');
  assert.equal(call.body.get('line_items[0][price_data][recurring][interval]'),'month');assert.equal(call.body.get('subscription_data[metadata][honBindingKey]'),b.bindingKey);
  // Replay after the school already paid: no second session.
  assert.equal((await a.openCheckout({...req,reopen:true})).outcome,'ALREADY_PAID');assert.equal(created,1);
  for(const bad of [{amountMinor:50},{successUrl:'http://x'},{bindingKey:'nope'}])await assert.rejects(()=>a.openCheckout({...req,...bad,reopen:false}),e=>e.outcome==='PRE_SEND');
  // A lifetime binding is a one-time card payment.
  const l=binding('ONE_TIME');await a.openCheckout({...req,bindingId:l.bindingId,bindingKey:l.bindingKey,requirements:l.requirements,amountMinor:209700,reopen:false}).catch(()=>{});
  const lc=s.calls.at(-1);assert.equal(lc.body.get('mode'),'payment');assert.equal(lc.body.get('payment_intent_data[metadata][honBindingId]'),l.bindingId);assert.equal(lc.body.get('line_items[0][price_data][recurring][interval]'),null);
});

test('B0 P2: bind only from a completed paid session of this binding; schedule created from the subscription once',async()=>{
  const b=binding(),sub={id:'sub_S1',customer:'cus_A1',schedule:null,metadata:{honBindingId:b.bindingId}};
  const session=(over={})=>({id:'cs_test_A1',status:'complete',payment_status:'paid',mode:'subscription',customer:'cus_A1',subscription:sub,metadata:{honBindingId:b.bindingId,honBindingKey:b.bindingKey},...over});
  let current=session();const s=sim({'GET /v1/checkout/sessions/cs_test_A1':()=>current,'POST /v1/subscription_schedules':({body})=>{assert.equal(body.get('from_subscription'),'sub_S1');return {id:'sub_sched_C1'};}});
  const a=adapter(s),req={bindingId:b.bindingId,bindingKey:b.bindingKey,requirementsDigest:b.requirementsDigest,requirements:b.requirements,checkoutSessionReference:'cs_test_A1'};
  const o=await a.bindOrFindSchedule(req);
  assert.deepEqual(o,{identity:'STRIPE_TEST',mode:'TEST',outcome:'BOUND',bindingId:b.bindingId,bindingKey:b.bindingKey,requirementsDigest:b.requirementsDigest,accountReference:'cus_A1',subscriptionReference:'sub_S1',scheduleReference:'sub_sched_C1',automaticCalendarTransition:true,automaticCollectionEnabled:true});
  assert.equal(s.calls.find(x=>x.key==='POST /v1/subscription_schedules').idem,'hon-schedule-'+b.bindingKey);
  current=session({subscription:{...sub,schedule:'sub_sched_C9'}});const before=s.calls.length;
  assert.equal((await a.bindOrFindSchedule(req)).scheduleReference,'sub_sched_C9');assert.equal(s.calls.slice(before).some(x=>x.key.startsWith('POST')),false);
  for(const over of [{payment_status:'unpaid'},{status:'open'},{metadata:{honBindingId:K(),honBindingKey:b.bindingKey}},{mode:'payment'}]){current=session(over);await assert.rejects(()=>a.bindOrFindSchedule(req));}
  await assert.rejects(()=>a.bindOrFindSchedule({...req,checkoutSessionReference:undefined}),e=>e.outcome==='PRE_SEND');
  // Lifetime: the payment intent is both references; nothing is collected by HON.
  const l=binding('ONE_TIME');current={id:'cs_test_A1',status:'complete',payment_status:'paid',mode:'payment',customer:'cus_A1',payment_intent:'pi_P1',metadata:{honBindingId:l.bindingId,honBindingKey:l.bindingKey}};
  const lo=await a.bindOrFindSchedule({...req,bindingId:l.bindingId,bindingKey:l.bindingKey,requirements:l.requirements});
  assert.deepEqual([lo.subscriptionReference,lo.scheduleReference,lo.automaticCollectionEnabled],['pi_P1','pi_P1',false]);
});

test('B0 P2: stop never refunds; cancel-unpaid refuses once money was collected; credit is idempotent on its key',async()=>{
  let subStatus='active',paidInvoices=[];const s=sim({'GET /v1/subscriptions/sub_S1':()=>({id:'sub_S1',status:subStatus}),'DELETE /v1/subscriptions/sub_S1':()=>{subStatus='canceled';return {id:'sub_S1',status:'canceled'};},
    'GET /v1/invoices':()=>({data:paidInvoices}),'POST /v1/customers/cus_A1/balance_transactions':({body})=>({id:'cbtxn_1',customer:'cus_A1',amount:Number(body.get('amount'))})});
  const a=adapter(s),r={bindingId:K(),accountReference:'cus_A1',subscriptionReference:'sub_S1',scheduleReference:'sub_sched_C1'};
  assert.deepEqual(await a.stopScheduleNoRefund(r),{outcome:'STOPPED_NO_REFUND',bindingId:r.bindingId,scheduleReference:'sub_sched_C1',refundSent:false});
  const del=s.calls.find(x=>x.key==='DELETE /v1/subscriptions/sub_S1');assert.equal(del.query.get('prorate'),'false');assert.equal(del.query.get('invoice_now'),'false');
  const n=s.calls.length;await a.stopScheduleNoRefund(r);assert.equal(s.calls.slice(n).filter(x=>x.key.startsWith('DELETE')).length,0);
  assert.equal(s.calls.some(x=>/refund/.test(x.key)),false);
  subStatus='active';paidInvoices=[{id:'in_1'}];assert.equal((await a.cancelUnpaidSchedule(r)).outcome,'COLLECTED');
  paidInvoices=[];assert.equal((await a.cancelUnpaidSchedule(r)).outcome,'CANCELLED_NOTHING_COLLECTED');
  const cr=await a.creditCustomerBalance({accountReference:'cus_A1',amountMinor:10000,currency:'USD',creditKey:'welcome-credit-key-1'});
  assert.deepEqual(cr,{outcome:'CREDITED',creditKey:'welcome-credit-key-1',amountMinor:10000});
  const call=s.calls.find(x=>x.key.endsWith('balance_transactions'));assert.equal(call.body.get('amount'),'-10000');assert.equal(call.idem,'hon-credit-welcome-credit-key-1');
});

function service(binding,provider,calls){
  const billing={async call(op,args,validate){calls.push([op,args]);
    if(op==='readScheduleBindingForProvider'){assert.equal(args[0],binding.bindingId);return validate({binding,replayed:true});}
    if(op==='recordScheduleBindingObservation'){const o=JSON.parse(args[1]);Object.assign(binding,{status:'BOUND_TEST_ONLY',statusReason:'BINDING_OBSERVED_TEST_ONLY',version:2,providerAccountReference:o.accountReference,providerSubscriptionReference:o.subscriptionReference,providerScheduleReference:o.scheduleReference,boundAt:'2031-01-01T00:00:01.000Z'});return validate({binding,replayed:false});}
    if(op==='ingestScheduleEvidence'){const e=JSON.parse(args[0]);assert.equal(args[1],scheduleEvidenceDigest(e));return {providerEventId:e.eventId,bindingId:binding.bindingId,outcome:'APPLIED',reason:'QUALIFYING_PERIOD_RECORDED',billingStatus:'ACTIVE',qualifyingPaidPeriodCount:1,access:{accessActivation:'APPLIED',accessGranted:true},checkoutAvailable:false,billingEnabled:false};}
    throw Error('unexpected '+op);}};
  return new SaasScheduleBillingService(billing,provider);
}
const deliver=(svc,e,sig)=>{const body=JSON.stringify(e);return svc.handleStripeWebhook(Buffer.from(body),sig??sign(body));};

test('B0 P2 webhook: signed checkout completion binds; the invoice is applied as exact evidence; others go to B5',async()=>{
  const b=binding(),calls=[];const sub={id:'sub_S1',customer:'cus_A1',schedule:'sub_sched_C1',metadata:{honBindingId:b.bindingId}};
  const s=sim({'GET /v1/checkout/sessions/cs_test_A1':()=>({id:'cs_test_A1',status:'complete',payment_status:'paid',mode:'subscription',customer:'cus_A1',subscription:sub,metadata:{honBindingId:b.bindingId,honBindingKey:b.bindingKey}})});
  const svc=service(b,adapter(s),calls);
  const inv=event('invoice.paid',{id:'in_I1',object:'invoice',customer:'cus_A1',subscription:'sub_S1',currency:'usd',amount_paid:24900,billing_reason:'subscription_create',subscription_details:{metadata:{honBindingId:b.bindingId}},lines:{data:[{period:{start:NOW-10,end:NOW-10+31*86400}}]}});
  // The paid invoice before the bind: refused (non-2xx), Stripe redelivers.
  await assert.rejects(()=>deliver(svc,inv),e=>e.getStatus()===503);assert.equal(calls.some(x=>x[0]==='ingestScheduleEvidence'),false);
  const done=await deliver(svc,event('checkout.session.completed',{id:'cs_test_A1',object:'checkout.session',metadata:{honBindingId:b.bindingId}}));
  assert.deepEqual(done,{outcome:'BOUND',replayed:false});
  const obs=JSON.parse(calls.find(x=>x[0]==='recordScheduleBindingObservation')[1][1]);assert.equal(obs.identity,'STRIPE_TEST');assert.equal(obs.scheduleReference,'sub_sched_C1');
  assert.equal((await deliver(svc,inv)).outcome,'APPLIED');
  const ev=JSON.parse(calls.find(x=>x[0]==='ingestScheduleEvidence')[1][0]);
  assert.deepEqual(Object.keys(ev).sort(),['accountReference','amountMinor','bindingId','coveredPeriod','currency','eventId','eventType','invoiceReference','mode','occurredAt','provider','relatedInvoiceReference','scheduleReference','subscriptionReference']);
  assert.deepEqual([ev.provider,ev.eventType,ev.invoiceReference,ev.amountMinor,ev.subscriptionReference],['STRIPE','invoice.paid','in_I1',24900,'sub_S1']);
  // Not a schedule event: B5 handles it.
  assert.equal(await deliver(svc,event('checkout.session.completed',{id:'cs_test_Z',metadata:{honCheckoutId:K()}})),null);
  assert.equal(await deliver(svc,event('customer.created',{id:'cus_Z'})),null);
  // Another binding's references, live mode, forged or stale signatures, bad metadata: refused, nothing applied.
  const n=calls.filter(x=>x[0]==='ingestScheduleEvidence').length;
  await assert.rejects(()=>deliver(svc,{...inv,id:'evt_other1',data:{object:{...inv.data.object,subscription:'sub_OTHER'}}}),e=>e.getStatus()===400);
  await assert.rejects(()=>deliver(svc,{...inv,livemode:true}),e=>e.getStatus()===400);
  await assert.rejects(()=>deliver(svc,inv,sign('{}')),e=>e.getStatus()===400);
  await assert.rejects(()=>deliver(svc,inv,sign(JSON.stringify(inv),NOW-3600)),e=>e.getStatus()===400);
  await assert.rejects(()=>deliver(svc,event('invoice.paid',{...inv.data.object,subscription_details:{metadata:{honBindingId:'x'}}})),e=>e.getStatus()===400);
  assert.equal(calls.filter(x=>x[0]==='ingestScheduleEvidence').length,n);
});

test('B0 P2 webhook: lifetime checkout is its one payment; refunds resolve their binding server-side',async()=>{
  const b=binding('ONE_TIME'),calls=[];
  const s=sim({'GET /v1/checkout/sessions/cs_test_L1':()=>({id:'cs_test_L1',status:'complete',payment_status:'paid',mode:'payment',customer:'cus_A1',payment_intent:'pi_P1',metadata:{honBindingId:b.bindingId,honBindingKey:b.bindingKey}}),
    'GET /v1/charges/ch_C1':()=>({id:'ch_C1',invoice:null,payment_intent:{id:'pi_P1',metadata:{honBindingId:b.bindingId}}}),'GET /v1/charges/ch_X':()=>({id:'ch_X',invoice:null,payment_intent:{id:'pi_Z',metadata:{}}})});
  const svc=service(b,adapter(s),calls);
  const r=await deliver(svc,event('checkout.session.completed',{id:'cs_test_L1',object:'checkout.session',customer:'cus_A1',payment_intent:'pi_P1',payment_status:'paid',amount_total:209700,currency:'usd',metadata:{honBindingId:b.bindingId}}));
  assert.equal(r.outcome,'APPLIED');
  const ev=JSON.parse(calls.find(x=>x[0]==='ingestScheduleEvidence')[1][0]);
  assert.deepEqual([ev.eventType,ev.invoiceReference,ev.subscriptionReference,ev.coveredPeriod.endsAt,ev.amountMinor],['invoice.paid','pi_P1','pi_P1',null,209700]);
  await deliver(svc,event('charge.refunded',{id:'ch_C1',object:'charge',amount_refunded:209700,currency:'usd'}));
  const rf=JSON.parse(calls.filter(x=>x[0]==='ingestScheduleEvidence').at(-1)[1][0]);
  assert.deepEqual([rf.eventType,rf.relatedInvoiceReference,rf.invoiceReference,rf.amountMinor],['charge.refunded','pi_P1',null,209700]);
  assert.equal(await deliver(svc,event('charge.refunded',{id:'ch_X',object:'charge',amount_refunded:100,currency:'usd'})),null);
});

test('B0 P2 start: a hosted-checkout provider returns the page and leaves the binding pending; off by default nothing changes',async()=>{
  const b=binding(),opened=[];const provider={mode:'TEST',async openCheckout(r){opened.push(r);return {outcome:'OPENED',bindingId:r.bindingId,sessionReference:'cs_test_A1',checkoutUrl:'https://checkout.stripe.com/c/pay/cs_test_A1'};},async bindOrFindSchedule(){throw Error('must not bind before payment');}};
  const billing={async call(op){if(op==='startScheduleBinding')return {binding:b,replayed:opened.length>0};throw Error('unexpected '+op);}};
  const old=process.env.HON_PUBLIC_ORIGIN;process.env.HON_PUBLIC_ORIGIN='https://hon.example';
  try{const svc=new SaasScheduleBillingService(billing,provider),input={generationId:b.generationId,generationDigest:b.generationDigest,confirmation:c.SAAS_SCHEDULE_BINDING_CONFIRMATION};
    const r=await svc.start('verified-purchaser',b.schoolId,input,K());
    assert.deepEqual(r.checkout,{outcome:'OPENED',checkoutUrl:'https://checkout.stripe.com/c/pay/cs_test_A1'});assert.equal(r.binding.status,'PENDING_PROVIDER_BINDING');
    assert.equal(opened[0].amountMinor,24900);assert.equal(opened[0].reopen,false);assert.match(opened[0].successUrl,/^https:\/\/hon\.example\/staff\/subscription\?binding=/);
    await svc.start('verified-purchaser',b.schoolId,input,K());assert.equal(opened[1].reopen,true);
    delete process.env.HON_PUBLIC_ORIGIN;await assert.rejects(()=>svc.start('verified-purchaser',b.schoolId,input,K()),e=>e.getResponse().code==='SAAS_PAYMENTS_NOT_CONFIGURED');
    // The webhook route is inert without the Stripe schedule adapter.
    assert.equal(await new SaasScheduleBillingService(billing,{}).handleStripeWebhook(Buffer.from('{}'),undefined),null);
  }finally{if(old===undefined)delete process.env.HON_PUBLIC_ORIGIN;else process.env.HON_PUBLIC_ORIGIN=old;}
});

// ---------- 0783 (B1): the same adapter in LIVE mode, behind an off switch ----------
// Built at run time: a fixture, never a real key (and not a key-shaped literal in the source).
const LKEY=['sk','live','fixtureKeyForTestsOnly0123456789'].join('_');
const liveAdapter=s=>new StripeScheduleLiveAdapter({secretKey:LKEY,webhookSecret:SECRET,transport:s.transport,now:()=>NOW*1000});
const liveBinding=(...a)=>({...binding(...a),mode:'LIVE'});

test('0783: live is off unless the live flag and both live keys are set; test and live never run together',()=>{
  const test={HON_SAAS_SCHEDULE_STRIPE_TEST:'1',STRIPE_TEST_SECRET_KEY:KEY,STRIPE_TEST_WEBHOOK_SECRET:SECRET};
  const live={HON_SAAS_LIVE_PAYMENTS_APPROVED:'true',STRIPE_LIVE_SECRET_KEY:LKEY,STRIPE_LIVE_WEBHOOK_SECRET:SECRET};
  // Live keys alone, or the flag set to false, change nothing.
  assert.equal(scheduleProviderFromEnvironment({STRIPE_LIVE_SECRET_KEY:LKEY,STRIPE_LIVE_WEBHOOK_SECRET:SECRET}),null);
  assert.equal(scheduleProviderFromEnvironment({...live,HON_SAAS_LIVE_PAYMENTS_APPROVED:'false'}),null);
  assert.equal(scheduleProviderFromEnvironment({...test,HON_SAAS_LIVE_PAYMENTS_APPROVED:'false'}).mode,'TEST');
  const a=scheduleProviderFromEnvironment(live);assert.deepEqual([a.identity,a.mode],['STRIPE_LIVE','LIVE']);
  // Refused at startup: both switches, a missing live credential, a test key in the live slot, or an unclear flag value.
  for(const env of [{...live,...test},{...live,STRIPE_LIVE_WEBHOOK_SECRET:''},{...live,STRIPE_LIVE_SECRET_KEY:undefined},{...live,STRIPE_LIVE_SECRET_KEY:KEY},{...live,HON_SAAS_LIVE_PAYMENTS_APPROVED:'yes'}])
    assert.throws(()=>scheduleProviderFromEnvironment(env),SchedulePaymentsConfigurationError);
  // The adapters themselves refuse the other mode's key.
  assert.throws(()=>new StripeScheduleLiveAdapter({secretKey:KEY,webhookSecret:SECRET}));
  assert.throws(()=>new StripeScheduleTestAdapter({secretKey:LKEY,webhookSecret:SECRET}),e=>e.reason==='LIVE_MODE_REFUSED');
});

test('0783: a live adapter takes only live sessions, objects and events, and reports the STRIPE_LIVE identity',async()=>{
  const b=liveBinding(),sub={id:'sub_S1',customer:'cus_A1',schedule:'sub_sched_C1',livemode:true,metadata:{honBindingId:b.bindingId}};
  let liveObjects=true;
  const s=sim({'POST /v1/checkout/sessions':({body})=>({id:'cs_live_A1',object:'checkout.session',livemode:liveObjects,status:'open',url:'https://checkout.stripe.com/c/pay/cs_live_A1',client_reference_id:body.get('client_reference_id'),metadata:{honBindingId:body.get('metadata[honBindingId]')}}),
    'GET /v1/checkout/sessions/cs_live_A1':()=>({id:'cs_live_A1',livemode:liveObjects,status:'complete',payment_status:'paid',mode:'subscription',customer:'cus_A1',subscription:sub,metadata:{honBindingId:b.bindingId,honBindingKey:b.bindingKey}})});
  const a=liveAdapter(s),req={bindingId:b.bindingId,bindingKey:b.bindingKey,requirementsDigest:b.requirementsDigest,requirements:b.requirements};
  const open={...req,amountMinor:24900,productName:'HON OS (monthly)',successUrl:'https://hon.example/s?result=success',cancelUrl:'https://hon.example/s?result=cancelled',reopen:false};
  assert.equal((await a.openCheckout(open)).sessionReference,'cs_live_A1');
  assert.equal(s.calls[0].body.get('metadata[honMode]'),'live');assert.match(s.calls[0].query.toString()+s.calls[0].key,/checkout\/sessions/);
  const o=await a.bindOrFindSchedule({...req,checkoutSessionReference:'cs_live_A1'});
  assert.deepEqual([o.identity,o.mode,o.subscriptionReference],['STRIPE_LIVE','LIVE','sub_S1']);
  // A test session id, or a test object answered to the live key, is refused.
  await assert.rejects(()=>a.bindOrFindSchedule({...req,checkoutSessionReference:'cs_test_A1'}),e=>e.outcome==='PRE_SEND');
  liveObjects=false;await assert.rejects(()=>a.openCheckout(open),e=>e.reason==='LIVE_MODE_REFUSED');
  // And the test adapter still refuses every live object.
  liveObjects=true;await assert.rejects(()=>adapter(s).openCheckout(open),e=>e.reason==='LIVE_MODE_REFUSED');
});

test('0783: a binding is served only by an adapter of its own mode; webhooks of the other mode are refused',async()=>{
  // Live adapter, live binding: the signed live invoice is applied with mode LIVE.
  const b=liveBinding('MONTHLY','BOUND_TEST_ONLY'),calls=[],svc=service(b,liveAdapter(sim({})),calls);
  const inv=event('invoice.paid',{id:'in_I1',object:'invoice',customer:'cus_A1',subscription:'sub_S1',currency:'usd',amount_paid:24900,billing_reason:'subscription_create',subscription_details:{metadata:{honBindingId:b.bindingId}},lines:{data:[{period:{start:NOW-10,end:NOW-10+31*86400}}]}},{livemode:true});
  assert.equal((await deliver(svc,inv)).outcome,'APPLIED');
  assert.equal(JSON.parse(calls.find(x=>x[0]==='ingestScheduleEvidence')[1][0]).mode,'LIVE');
  // A test event at the live endpoint, or a live event naming a test binding: refused, nothing applied.
  const n=calls.filter(x=>x[0]==='ingestScheduleEvidence').length;
  await assert.rejects(()=>deliver(svc,{...inv,livemode:false}),e=>e.getStatus()===400);
  const t=binding('MONTHLY','BOUND_TEST_ONLY'),tcalls=[];
  await assert.rejects(()=>deliver(service(t,liveAdapter(sim({})),tcalls),{...inv,data:{object:{...inv.data.object,subscription_details:{metadata:{honBindingId:t.bindingId}}}}}),e=>e.getStatus()===400&&e.getResponse().reason==='MODE_MISMATCH');
  assert.equal(calls.filter(x=>x[0]==='ingestScheduleEvidence').length+tcalls.filter(x=>x[0]==='ingestScheduleEvidence').length,n);
  // Start: a pending binding of the other mode never reaches the provider.
  const opened=[],provider={mode:'TEST',async openCheckout(r){opened.push(r);return {outcome:'OPENED',bindingId:r.bindingId,sessionReference:'cs_test_A1',checkoutUrl:'https://checkout.stripe.com/c/pay/cs_test_A1'};}};
  const lb=liveBinding(),billing={async call(op){if(op==='startScheduleBinding')return {binding:lb,replayed:false};throw Error('unexpected '+op);}};
  await assert.rejects(()=>new SaasScheduleBillingService(billing,provider).start('verified-purchaser',lb.schoolId,{generationId:lb.generationId,generationDigest:lb.generationDigest,confirmation:c.SAAS_SCHEDULE_BINDING_CONFIRMATION},K()),
    e=>e.getResponse().code==='SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH');
  assert.equal(opened.length,0);
});

test('0783: HQ can turn live on only when this API runs live; the school sees OFF unless the database and API agree',async()=>{
  const program=(status='OFF')=>({status,tuitionStatus:'OFF',paidAccessStatus:'OFF',liveTuitionConnections:0,paidAccessSchools:0,accessReviewsOpen:0,provider:'STRIPE',authorizationReference:status==='LIVE'?'OWNER OK':null,version:1,changedAt:'2031-01-01T00:00:00.000Z',cardDataStored:false,paidAccessProgram:'INACTIVE',openLiveBindings:0});
  const sent=[];let dbMode='LIVE';
  const billing={async call(op,args,validate){sent.push(op);
    if(op==='readLivePaymentProgram')return validate(program());
    if(op==='setLivePaymentProgram')return validate({program:program('LIVE'),replayed:false});
    if(op==='readSchoolCheckoutMode')return validate({schoolId:args[1],mode:dbMode,asOf:'2031-01-01T00:00:00.000Z'});
    throw Error('unexpected '+op);}};
  const on={action:'TURN_ON_LIVE',expectedVersion:1,authorizationReference:'OWNER OK',confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION};
  const testApi=new SaasScheduleBillingService(billing,adapter(sim({}))),liveApi=new SaasScheduleBillingService(billing,liveAdapter(sim({})));
  const offApi=new SaasScheduleBillingService(billing,{identity:'UNCONFIGURED',mode:'TEST'});
  assert.deepEqual((await testApi.readLiveProgram('hq')).apiMode,'TEST');assert.equal((await testApi.readLiveProgram('hq')).tuitionApiMode,'OFF');
  await assert.rejects(()=>testApi.setLiveProgram('hq',on,K()),e=>e.getResponse().code==='SAAS_LIVE_PAYMENTS_NOT_CONFIGURED');
  assert.equal(sent.includes('setLivePaymentProgram'),false);
  assert.equal((await liveApi.setLiveProgram('hq',on,K())).program.status,'LIVE');
  // 0784: live tuition needs this API's live tuition adapter too.
  const tuitionOn={action:'TURN_ON_LIVE_TUITION',expectedVersion:1,authorizationReference:'OWNER OK',confirmation:c.SAAS_LIVE_TUITION_ON_CONFIRMATION};
  await assert.rejects(()=>liveApi.setLiveProgram('hq',tuitionOn,K()),e=>e.getResponse().code==='SAAS_LIVE_TUITION_NOT_CONFIGURED');
  const tuitionLive=new SaasScheduleBillingService(billing,adapter(sim({})),new Map([['STRIPE_CONNECT',{mode:'LIVE',readiness:()=>'READY'}]]));
  assert.equal((await tuitionLive.readLiveProgram('hq')).tuitionApiMode,'LIVE');
  assert.equal((await tuitionLive.setLiveProgram('hq',tuitionOn,K())).program.status,'LIVE');
  await assert.rejects(()=>tuitionLive.setLiveProgram('hq',{...tuitionOn,confirmation:c.SAAS_LIVE_PAYMENTS_ON_CONFIRMATION},K()),e=>e.getStatus()===400);
  // 0809: paid access needs this API's live plan adapter too.
  const paidOn={action:'TURN_ON_PAID_ACCESS',expectedVersion:1,authorizationReference:'OWNER OK',confirmation:c.SAAS_PAID_ACCESS_ON_CONFIRMATION};
  const before=sent.filter(x=>x==='setLivePaymentProgram').length;
  await assert.rejects(()=>testApi.setLiveProgram('hq',paidOn,K()),e=>e.getResponse().code==='SAAS_LIVE_PAYMENTS_NOT_CONFIGURED');
  assert.equal(sent.filter(x=>x==='setLivePaymentProgram').length,before);
  await liveApi.setLiveProgram('hq',paidOn,K());
  assert.equal(sent.filter(x=>x==='setLivePaymentProgram').length,before+1);
  await assert.rejects(()=>liveApi.setLiveProgram('hq',{...paidOn,confirmation:c.SAAS_PAID_ACCESS_OFF_CONFIRMATION},K()),e=>e.getStatus()===400);
  // The wrong confirmation phrase, or an off action with the on phrase, is refused before the database.
  for(const bad of [{...on,confirmation:'yes'},{...on,action:'TURN_OFF'},{...on,extra:1}])await assert.rejects(()=>liveApi.setLiveProgram('hq',bad,K()),e=>e.getStatus()===400);
  const school=K();
  assert.equal((await liveApi.readCheckoutMode('p',school)).mode,'LIVE');
  assert.equal((await testApi.readCheckoutMode('p',school)).mode,'OFF');
  dbMode='TEST';assert.equal((await testApi.readCheckoutMode('p',school)).mode,'TEST');
  assert.equal((await liveApi.readCheckoutMode('p',school)).mode,'OFF');
  assert.equal((await offApi.readCheckoutMode('p',school)).mode,'OFF');
});

// ---------- 0811: a group plan charges the first location plus each extra location ----------
test('0811: a group plan opens one page with the first location and each extra location as separate lines totalling the locked price',async()=>{
  const b=binding(),locations={count:3,extraCount:2,basePriceMinor:24900,extraLocationPriceMinor:19700},total=24900+2*19700;
  const requirements={...b.requirements,lockedPriceMinor:total,locations};
  const s=sim({'POST /v1/checkout/sessions':({body})=>({id:'cs_test_G1',object:'checkout.session',livemode:false,status:'open',url:'https://checkout.stripe.com/c/pay/cs_test_G1',client_reference_id:body.get('client_reference_id'),metadata:{honBindingId:body.get('metadata[honBindingId]')}})});
  const a=adapter(s),req={bindingId:b.bindingId,bindingKey:b.bindingKey,requirementsDigest:b.requirementsDigest,amountMinor:total,productName:'HON OS (monthly)',successUrl:'https://hon.example/s?r=1',cancelUrl:'https://hon.example/s?r=0',reopen:false};
  // Through the service's provider requirements (initialAmountMinor), exactly as production sends it.
  const provider={...requirements,initialAmountMinor:total,renewalAmountMinor:total};
  assert.equal((await a.openCheckout({...req,requirements:provider})).outcome,'OPENED');
  const body=s.calls[0].body;
  assert.deepEqual([body.get('line_items[0][quantity]'),body.get('line_items[0][price_data][unit_amount]'),body.get('line_items[0][price_data][product_data][name]')],['1','24900','HON OS (monthly)']);
  assert.deepEqual([body.get('line_items[1][quantity]'),body.get('line_items[1][price_data][unit_amount]'),body.get('line_items[1][price_data][product_data][name]')],['2','19700','Extra locations']);
  assert.equal(body.get('line_items[1][price_data][recurring][interval]'),'month');assert.equal(body.get('line_items[2][quantity]'),null);
  // Annual founder: one extra location, yearly lines.
  const annual={...provider,billingInterval:'ANNUAL',locations:{count:2,extraCount:1,basePriceMinor:149400,extraLocationPriceMinor:118200},initialAmountMinor:267600,renewalAmountMinor:267600};
  await a.openCheckout({...req,bindingId:K(),bindingKey:K(),requirements:annual,amountMinor:267600,productName:'HON OS (annual)'}).catch(()=>{});
  const yb=s.calls.at(-1).body;assert.deepEqual([yb.get('line_items[1][quantity]'),yb.get('line_items[1][price_data][unit_amount]'),yb.get('line_items[1][price_data][product_data][name]'),yb.get('line_items[1][price_data][recurring][interval]')],['1','118200','Extra location','year']);
  // Anything that does not add up, or a lifetime group, is refused before any call.
  const n=s.calls.length;
  for(const bad of [{amountMinor:total+1,requirements:provider},{requirements:{...provider,initialAmountMinor:total-1}},{requirements:{...provider,locations:{...locations,count:4}}},
    {requirements:{...provider,locations:{...locations,extraLocationPriceMinor:19600}}},{requirements:{...provider,billingInterval:'ONE_TIME'}}])
    await assert.rejects(()=>a.openCheckout({...req,...bad}),e=>e.outcome==='PRE_SEND');
  assert.equal(s.calls.length,n);
});

test('0811: the start passes the group split to the provider and the location read checks its school',async()=>{
  const b=binding(),total=24900+19700;b.requirements={...b.requirements,lockedPriceMinor:total,locations:{count:2,extraCount:1,basePriceMinor:24900,extraLocationPriceMinor:19700}};
  const opened=[],provider={mode:'TEST',async openCheckout(r){opened.push(r);return {outcome:'OPENED',bindingId:r.bindingId,sessionReference:'cs_test_A1',checkoutUrl:'https://checkout.stripe.com/c/pay/cs_test_A1'};}};
  const pricing={schoolId:b.schoolId,locationCount:2,extraLocationCount:1,extraLocationPrices:[{offerKind:'REGULAR_MONTHLY',priceMinor:19700}],asOf:'2031-01-01T00:00:00.000Z'};
  const sent=[],billing={async call(op,params,validate){sent.push([op,params]);if(op==='startScheduleBinding')return {binding:b,replayed:false};if(op==='readSchoolLocationPricing')return validate(pricing);throw Error('unexpected '+op);}};
  const old=process.env.HON_PUBLIC_ORIGIN;process.env.HON_PUBLIC_ORIGIN='https://hon.example';
  try{const svc=new SaasScheduleBillingService(billing,provider);
    const input={generationId:b.generationId,generationDigest:b.generationDigest,confirmation:c.SAAS_SCHEDULE_BINDING_CONFIRMATION,expectedLockedPriceMinor:total};
    await svc.start('verified-purchaser',b.schoolId,input,K());
    assert.equal(opened[0].amountMinor,total);assert.deepEqual(opened[0].requirements.locations,b.requirements.locations);assert.equal(opened[0].requirements.initialAmountMinor,total);
    assert.equal(JSON.parse(sent[0][1][2]).expectedLockedPriceMinor,total);
    assert.deepEqual(await svc.readLocationPricing('verified-purchaser',b.schoolId),pricing);
    await assert.rejects(()=>svc.readLocationPricing('verified-purchaser',K()),e=>e.getResponse().code==='SAAS_UNAVAILABLE');
    for(const bad of [{...input,expectedLockedPriceMinor:'44600'},{...input,expectedLockedPriceMinor:50},{...input,extra:1}])
      await assert.rejects(()=>svc.start('verified-purchaser',b.schoolId,bad,K()),e=>e.getResponse().code==='INVALID_SAAS_INPUT');
  }finally{if(old===undefined)delete process.env.HON_PUBLIC_ORIGIN;else process.env.HON_PUBLIC_ORIGIN=old;}
});

// 0812: the owner adds or closes a location after subscribing.
function stripeState(over={}){
  const st={schedule:{id:'sub_sched_C1',status:'active',subscription:'sub_S1',end_behavior:'release',phases:[{}]},
    items:[{id:'si_B',quantity:1,price:{unit_amount:24900}}],invoice:null,decline:false,...over};
  const calls=[];
  const transport=async(url,init)=>{const u=new URL(url),key=`${init.method} ${u.pathname}`,body=new URLSearchParams(init.body??'');
    calls.push({key,body,idem:init.headers['Idempotency-Key']??null});
    const ok=o=>new Response(JSON.stringify(o),{status:200,headers:{'content-type':'application/json'}});
    const sub=()=>({id:'sub_S1',status:'active',customer:'cus_A1',metadata:{honBindingId:st.bindingId},items:{data:st.items},latest_invoice:st.invoice});
    if(key==='GET /v1/subscription_schedules/sub_sched_C1')return ok(st.schedule);
    if(key==='POST /v1/subscription_schedules/sub_sched_C1/release'){st.schedule={...st.schedule,status:'released',subscription:null};return ok(st.schedule);}
    if(key==='GET /v1/subscriptions/sub_S1')return ok(sub());
    if(key==='POST /v1/products')return ok({id:'prod_X1',name:body.get('name')});
    if(key==='POST /v1/subscriptions/sub_S1'){
      if(st.decline)return new Response('{"error":{"type":"card_error"}}',{status:402});
      if(body.get('items[0][deleted]')==='true')st.items=st.items.filter(i=>i.id!==body.get('items[0][id]'));
      else if(body.get('items[0][id]')&&body.get('items[0][price_data][unit_amount]'))st.items=st.items.map(i=>i.id===body.get('items[0][id]')?{...i,quantity:Number(body.get('items[0][quantity]')),price:{product:body.get('items[0][price_data][product]'),unit_amount:Number(body.get('items[0][price_data][unit_amount]'))}}:i);
      else if(body.get('items[0][id]'))st.items=st.items.map(i=>i.id===body.get('items[0][id]')?{...i,quantity:Number(body.get('items[0][quantity]'))}:i);
      else st.items=[...st.items,{id:'si_E',quantity:Number(body.get('items[0][quantity]')),price:{unit_amount:Number(body.get('items[0][price_data][unit_amount]'))}}];
      if(body.get('proration_behavior')==='always_invoice')st.invoice={id:'in_P1',billing_reason:'subscription_update',status:'paid',amount_paid:9850,created:NOW-3};
      return ok(sub());}
    return new Response('{}',{status:404});};
  return {st,calls,transport};
}
const changeReq=(bindingId,over={})=>({bindingId,changeKey:K(),accountReference:'cus_A1',subscriptionReference:'sub_S1',scheduleReference:'sub_sched_C1',
  billingInterval:'MONTHLY',basePriceMinor:24900,extraCountBefore:0,extraCountAfter:1,extraLocationPriceMinor:19700,prorate:true,...over});

test('0812: an added location is charged now for the rest of the period, declined charges change nothing, a replay is read back',async()=>{
  const bindingId=K(),s=stripeState({bindingId});s.st.bindingId=bindingId;const a=adapter(s);
  const r=changeReq(bindingId);
  // The change time is the proration invoice's own time (so a renewal after it is checked against the new total).
  assert.deepEqual(await a.changeLocations(r),{outcome:'APPLIED',changeKey:r.changeKey,invoiceReference:'in_P1',proratedAmountMinor:9850,changedAt:new Date((NOW-3)*1000).toISOString()});
  // The checkout schedule is released first; a new "Extra locations" line at the plan's own extra price; charged now or refused.
  assert.ok(s.calls.findIndex(x=>x.key.endsWith('/release'))<s.calls.findIndex(x=>x.key==='POST /v1/subscriptions/sub_S1'));
  const upd=s.calls.find(x=>x.key==='POST /v1/subscriptions/sub_S1');
  assert.deepEqual([upd.idem,upd.body.get('proration_behavior'),upd.body.get('payment_behavior'),upd.body.get('items[0][price_data][product]'),upd.body.get('items[0][price_data][unit_amount]'),upd.body.get('items[0][price_data][recurring][interval]'),upd.body.get('items[0][quantity]')],
    ['hon-location-'+r.changeKey,'always_invoice','error_if_incomplete','prod_X1','19700','month','1']);
  assert.equal(s.calls.find(x=>x.key==='POST /v1/products').idem,'hon-location-product-'+bindingId);
  // Same change again: already in place, read back, nothing sent.
  const n=s.calls.length;assert.equal((await a.changeLocations(r)).invoiceReference,'in_P1');assert.equal(s.calls.slice(n).some(x=>x.key.startsWith('POST')),false);
  // A second extra location raises the quantity of the same line.
  const r2=changeReq(bindingId,{extraCountBefore:1,extraCountAfter:2});await a.changeLocations(r2);
  assert.equal(s.calls.at(-1).body.get('items[0][id]'),'si_E');assert.equal(s.calls.at(-1).body.get('items[0][quantity]'),'2');
  // Declined: 402, nothing changed.
  s.st.decline=true;await assert.rejects(()=>a.changeLocations(changeReq(bindingId,{extraCountBefore:2,extraCountAfter:3})),e=>e.outcome==='FAILED'&&e.reason==='PAYMENT_FAILED');
  assert.equal(s.st.items.find(i=>i.id==='si_E').quantity,2);
  // A count the provider does not have, a jump of two, a mismatched flag or another price: never sent.
  for(const bad of [{extraCountBefore:0,extraCountAfter:2},{prorate:false},{billingInterval:'ONE_TIME'},{changeKey:'x'}])
    await assert.rejects(()=>a.changeLocations(changeReq(bindingId,bad)),e=>e.outcome==='PRE_SEND');
  // Someone else changed the count: nothing is sent and the change definitely failed (it never waits forever).
  s.st.decline=false;const before=s.calls.length;
  await assert.rejects(()=>a.changeLocations(changeReq(bindingId,{extraCountBefore:5,extraCountAfter:6})),e=>e.outcome==='FAILED'&&e.reason==='CHANGED_BEFORE_PROVIDER');
  assert.equal(s.calls.slice(before).some(x=>x.key==='POST /v1/subscriptions/sub_S1'),false);
  await assert.rejects(()=>a.changeLocations(changeReq(bindingId,{extraCountBefore:2,extraCountAfter:3,extraLocationPriceMinor:15760})),e=>e.outcome==='UNKNOWN');
});

test('0812: a closed location comes off the next bill with no proration and never a refund',async()=>{
  const bindingId=K(),s=stripeState({schedule:{id:'sub_sched_C1',status:'released',subscription:null},items:[{id:'si_B',quantity:1,price:{unit_amount:24900}},{id:'si_E',quantity:2,price:{unit_amount:19700}}]});
  s.st.bindingId=bindingId;const a=adapter(s);
  const r=changeReq(bindingId,{extraCountBefore:2,extraCountAfter:1,prorate:false});
  assert.deepEqual(await a.changeLocations(r),{outcome:'APPLIED',changeKey:r.changeKey,invoiceReference:null,proratedAmountMinor:null,changedAt:new Date(NOW*1000).toISOString()});
  // Read back later (already in place): the time is not known, so the database uses the request time.
  assert.equal((await a.changeLocations(r)).changedAt,null);
  const upd=s.calls.find(x=>x.key==='POST /v1/subscriptions/sub_S1');
  assert.deepEqual([upd.body.get('proration_behavior'),upd.body.get('payment_behavior'),upd.body.get('items[0][quantity]')],['none',null,'1']);
  assert.equal(s.calls.some(x=>x.key.endsWith('/release')||/refund/.test(x.key)),false);
  await a.changeLocations(changeReq(bindingId,{extraCountBefore:1,extraCountAfter:0,prorate:false}));
  assert.equal(s.calls.at(-1).body.get('items[0][deleted]'),'true');assert.deepEqual(s.st.items.map(i=>i.id),['si_B']);
  // A schedule with more than HON's one phase is never released or changed.
  const t=stripeState({schedule:{id:'sub_sched_C1',status:'active',subscription:'sub_S1',end_behavior:'release',phases:[{},{}]}});t.st.bindingId=bindingId;
  await assert.rejects(()=>adapter(t).changeLocations(changeReq(bindingId)),e=>e.outcome==='PRE_SEND');assert.equal(t.calls.some(x=>x.key.startsWith('POST')),false);
});

test('0812 service: confirmed total -> provider -> one definite record; unknown stays pending; proration invoices are not paid periods',async()=>{
  const school=K(),org=K(),bindingId=K(),changeId=K();
  const change=(status,over={})=>({changeId,organizationId:org,kind:'ADD',status,schoolId:status==='APPLIED'?K():null,schoolName:'Westside',fromCount:1,toCount:2,billed:true,
    extraLocationPriceMinor:19700,recurringTotalMinor:44600,proratedAmountMinor:status==='APPLIED'?9850:null,failureReason:null,requestedAt:'2031-01-01T00:00:00.000Z',completedAt:status==='PENDING_PROVIDER'?null:'2031-01-01T00:00:01.000Z',...over});
  const instruction={bindingId,changeKey:changeId,mode:'TEST',accountReference:'cus_A1',subscriptionReference:'sub_S1',scheduleReference:'sub_sched_C1',billingInterval:'MONTHLY',basePriceMinor:24900,extraCountBefore:0,extraCountAfter:1,extraLocationPriceMinor:19700,prorate:true};
  let answer,known=false;const sent=[],asked=[];
  const billing={async call(op,params,validate){sent.push([op,params]);
    if(op==='requestLocationChange')return validate({change:change('PENDING_PROVIDER'),provider:instruction,replayed:false});
    if(op==='completeLocationChange'){const o=JSON.parse(params[3]);return validate({change:change(o.status,o.status==='FAILED'?{failureReason:o.failureReason,proratedAmountMinor:null,schoolId:null}:{}),provider:null,replayed:false});}
    if(op==='locationChangeInvoiceKnown')return validate({known});
    if(op==='readScheduleBindingForProvider'){const b=binding('MONTHLY','BOUND_TEST_ONLY');b.bindingId=bindingId;return validate({binding:b,replayed:true});}
    throw Error('unexpected '+op);}};
  const provider={mode:'TEST',async changeLocations(r){asked.push(r);if(answer instanceof Error)throw answer;return answer;},verifyScheduleEvent:e=>JSON.parse(e.toString())};
  const svc=new SaasScheduleBillingService(billing,provider);
  const input={kind:'ADD',schoolName:'Westside',schoolSlug:'westside',timezone:'America/Los_Angeles',expectedRecurringTotalMinor:44600};
  answer={outcome:'APPLIED',changeKey:changeId,invoiceReference:'in_P1',proratedAmountMinor:9850,changedAt:'2031-01-01T00:00:00.500Z'};
  const done=await svc.changeLocations('verified-purchaser',school,input,K());
  assert.equal(done.change.status,'APPLIED');assert.equal(asked[0].changeKey,changeId);assert.equal('mode' in asked[0],false);
  assert.deepEqual(JSON.parse(sent.find(x=>x[0]==='completeLocationChange')[1][3]),{status:'APPLIED',changedAt:'2031-01-01T00:00:00.500Z',invoiceReference:'in_P1',proratedAmountMinor:9850});
  assert.equal(JSON.parse(sent[0][1][2]).expectedRecurringTotalMinor,44600);
  const {PaymentProviderError}=require('../dist/payments/payment-provider.js');
  answer=new PaymentProviderError('FAILED','PAYMENT_FAILED');sent.length=0;
  assert.equal((await svc.changeLocations('verified-purchaser',school,input,K())).change.failureReason,'PAYMENT_FAILED');
  answer=new PaymentProviderError('FAILED','CHANGED_BEFORE_PROVIDER');sent.length=0;
  assert.equal((await svc.changeLocations('verified-purchaser',school,input,K())).change.failureReason,'CHANGED_BEFORE_PROVIDER');
  // Unknown: nothing recorded, the same request retries.
  answer=new PaymentProviderError('UNKNOWN','PROVIDER_UNKNOWN');sent.length=0;
  await assert.rejects(()=>svc.changeLocations('verified-purchaser',school,input,K()),e=>e.getResponse().code==='SAAS_SCHEDULE_PROVIDER_UNAVAILABLE');
  assert.equal(sent.some(x=>x[0]==='completeLocationChange'),false);
  for(const bad of [{...input,expectedRecurringTotalMinor:'44600'},{...input,schoolSlug:'West Side'},{kind:'MOVE'}])
    await assert.rejects(()=>svc.changeLocations('verified-purchaser',school,bad,K()),e=>e.getResponse().code==='INVALID_SAAS_INPUT');
  // "Check again": the stored instruction of the waiting change, sent again under its own change key, then one record.
  billing.resume=true;const origCall=billing.call;
  billing.call=async(op,params,validate)=>op==='resumeLocationChange'?(sent.push([op,params]),validate({change:change('PENDING_PROVIDER'),provider:instruction,replayed:true})):origCall(op,params,validate);
  answer={outcome:'APPLIED',changeKey:changeId,invoiceReference:'in_P1',proratedAmountMinor:9850,changedAt:null};sent.length=0;asked.length=0;
  const resumed=await svc.resumeLocationChange('second-owner',school,changeId);
  assert.equal(resumed.change.status,'APPLIED');assert.equal(asked[0].changeKey,changeId);
  assert.deepEqual(sent.map(x=>x[0]),['resumeLocationChange','completeLocationChange']);assert.deepEqual(sent[0][1],['second-owner',school,changeId]);
  await assert.rejects(()=>svc.resumeLocationChange('second-owner',school,'not-a-uuid'),e=>e.getResponse().code==='INVALID_SAAS_INPUT');
  // An answer about another change is refused.
  await assert.rejects(()=>svc.resumeLocationChange('second-owner',school,K()),e=>e.getResponse().code==='SAAS_UNAVAILABLE');
  billing.call=origCall;
  // Another mode's API never sends it.
  const live=new SaasScheduleBillingService(billing,{...provider,mode:'LIVE'});asked.length=0;
  await assert.rejects(()=>live.changeLocations('verified-purchaser',school,input,K()),e=>e.getResponse().code==='SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH');assert.equal(asked.length,0);
  // Webhook: the ADD's proration invoice waits until its change records it, then is acknowledged without ingest.
  const inv=event('invoice.paid',{id:'in_P1',object:'invoice',customer:'cus_A1',subscription:'sub_S1',currency:'usd',amount_paid:9850,billing_reason:'subscription_update',subscription_details:{metadata:{honBindingId:bindingId}},lines:{data:[{period:{start:NOW,end:NOW+86400}}]}});
  await assert.rejects(()=>svc.handleStripeWebhook(Buffer.from(JSON.stringify(inv)),'sig'),e=>e.getStatus()===503);
  known=true;assert.deepEqual(await svc.handleStripeWebhook(Buffer.from(JSON.stringify(inv)),'sig'),{outcome:'LOCATION_CHANGE_INVOICE',replayed:false});
  assert.deepEqual(await svc.handleStripeWebhook(Buffer.from(JSON.stringify({...inv,type:'invoice.payment_failed'})),'sig'),{outcome:'LOCATION_CHANGE_NOT_CHARGED',replayed:false});
  assert.equal(sent.some(x=>x[0]==='ingestScheduleEvidence'),false);
});

// 0828: a paying plan moves to a cheaper plan from the next bill, or to a dearer one now.
const planReq=(bindingId,over={})=>({bindingId,changeKey:K(),accountReference:'cus_A1',subscriptionReference:'sub_S1',scheduleReference:'sub_sched_C1',
  billingInterval:'MONTHLY',fromBasePriceMinor:49700,toBasePriceMinor:24900,prorate:false,...over});
test('0828: the base line moves to the cheaper price with no proration; extra locations stay; a replay is read back',async()=>{
  const bindingId=K(),s=stripeState({items:[{id:'si_B',quantity:1,price:{product:'prod_H1',unit_amount:49700}},{id:'si_E',quantity:2,price:{product:'prod_X1',unit_amount:19700}}]});
  s.st.bindingId=bindingId;const a=adapter(s),r=planReq(bindingId);
  assert.deepEqual(await a.changePlan(r),{outcome:'APPLIED',changeKey:r.changeKey,invoiceReference:null,proratedAmountMinor:null,changedAt:new Date(NOW*1000).toISOString()});
  assert.ok(s.calls.findIndex(x=>x.key.endsWith('/release'))<s.calls.findIndex(x=>x.key==='POST /v1/subscriptions/sub_S1'),'the checkout schedule is released first');
  const upd=s.calls.find(x=>x.key==='POST /v1/subscriptions/sub_S1');
  assert.deepEqual([upd.idem,upd.body.get('items[0][id]'),upd.body.get('items[0][price_data][product]'),upd.body.get('items[0][price_data][unit_amount]'),
    upd.body.get('items[0][price_data][recurring][interval]'),upd.body.get('items[0][quantity]'),upd.body.get('proration_behavior'),upd.body.get('payment_behavior')],
    ['hon-plan-'+r.changeKey,'si_B','prod_H1','24900','month','1','none',null]);
  assert.deepEqual(s.st.items.map(i=>[i.id,i.price.unit_amount,i.quantity]),[['si_B',24900,1],['si_E',19700,2]]);
  assert.equal(s.calls.some(x=>/refund|invoices/.test(x.key)),false,'never a refund or an invoice now');
  const n=s.calls.length;assert.equal((await a.changePlan(r)).changedAt,null);assert.equal(s.calls.slice(n).some(x=>x.key.startsWith('POST')),false);
  // Someone else changed the base line: nothing sent, definitely failed.
  s.st.items=[{id:'si_B',quantity:1,price:{product:'prod_H1',unit_amount:30000}}];const before=s.calls.length;
  await assert.rejects(()=>a.changePlan(planReq(bindingId)),e=>e.outcome==='FAILED'&&e.reason==='CHANGED_BEFORE_PROVIDER');
  assert.equal(s.calls.slice(before).some(x=>x.key==='POST /v1/subscriptions/sub_S1'),false);
  s.st.items=[{id:'si_B',quantity:1,price:{product:'prod_H1',unit_amount:49700}},{id:'si_C',quantity:1,price:{product:'prod_H1',unit_amount:49700}}];
  await assert.rejects(()=>a.changePlan(planReq(bindingId)),e=>e.outcome==='UNKNOWN');
  for(const bad of [{toBasePriceMinor:49700},{toBasePriceMinor:60000},{prorate:true},{billingInterval:'ONE_TIME'},{changeKey:'x'},{fromBasePriceMinor:50}])
    await assert.rejects(()=>a.changePlan(planReq(bindingId,bad)),e=>e.outcome==='PRE_SEND');
  const t=stripeState({schedule:{id:'sub_sched_C1',status:'active',subscription:'sub_S1',end_behavior:'release',phases:[{},{}]}});t.st.bindingId=bindingId;
  await assert.rejects(()=>adapter(t).changePlan(planReq(bindingId)),e=>e.outcome==='PRE_SEND');assert.equal(t.calls.some(x=>x.key.startsWith('POST')),false);
});

test('0828: an upgrade is charged now for the rest of the period; declined changes nothing; a replay reads the same invoice',async()=>{
  const bindingId=K(),s=stripeState({items:[{id:'si_B',quantity:1,price:{product:'prod_H1',unit_amount:24900}}]});s.st.bindingId=bindingId;
  const a=adapter(s),up=over=>planReq(bindingId,{fromBasePriceMinor:24900,toBasePriceMinor:49700,prorate:true,...over});
  s.st.decline=true;await assert.rejects(()=>a.changePlan(up()),e=>e.outcome==='FAILED');assert.equal(s.st.items[0].price.unit_amount,24900,'declined: nothing changed');
  s.st.decline=false;const r=up();
  assert.deepEqual(await a.changePlan(r),{outcome:'APPLIED',changeKey:r.changeKey,invoiceReference:'in_P1',proratedAmountMinor:9850,changedAt:new Date((NOW-3)*1000).toISOString()});
  const upd=s.calls.filter(x=>x.key==='POST /v1/subscriptions/sub_S1').at(-1);
  assert.deepEqual([upd.idem,upd.body.get('items[0][price_data][unit_amount]'),upd.body.get('proration_behavior'),upd.body.get('payment_behavior')],
    ['hon-plan-'+r.changeKey,'49700','always_invoice','error_if_incomplete']);
  const n=s.calls.length;assert.equal((await a.changePlan(r)).invoiceReference,'in_P1');assert.equal(s.calls.slice(n).some(x=>x.key.startsWith('POST')),false);
  // A proration invoice that is not paid, or larger than the price difference, is not a definite answer.
  for(const inv of [{status:'open'},{amount_paid:24801},{billing_reason:'subscription_cycle'}]){
    s.st.invoice={id:'in_P1',billing_reason:'subscription_update',status:'paid',amount_paid:9850,created:NOW-3,...inv};
    await assert.rejects(()=>a.changePlan(r),e=>e.outcome==='UNKNOWN');}
});

test('0828 service: confirmed total -> provider -> one definite record; unknown stays pending; other mode never sends',async()=>{
  const school=K(),org=K(),bindingId=K(),changeId=K(),from=K(),to=K();
  const change=(status,over={})=>({changeId,organizationId:org,status,fromOfferId:from,fromPlanName:'HON OS Done With You',toOfferId:to,toPlanName:'HON OS',
    fromBasePriceMinor:49700,toBasePriceMinor:24900,recurringTotalMinor:24900,failureReason:null,proratedAmountMinor:null,requestedAt:'2031-01-01T00:00:00.000Z',
    completedAt:status==='PENDING_PROVIDER'?null:'2031-01-01T00:00:01.000Z',...over});
  const instruction={bindingId,changeKey:changeId,mode:'TEST',accountReference:'cus_A1',subscriptionReference:'sub_S1',scheduleReference:'sub_sched_C1',
    billingInterval:'MONTHLY',fromBasePriceMinor:49700,toBasePriceMinor:24900,prorate:false};
  let answer,provided=instruction;const sent=[],asked=[];
  const billing={async call(op,params,validate){sent.push([op,params]);
    if(op==='requestPlanChange'||op==='resumePlanChange')return validate({change:change('PENDING_PROVIDER'),provider:provided,replayed:op==='resumePlanChange'});
    if(op==='completePlanChange'){const o=JSON.parse(params[3]);return validate({change:change(o.status,o.status==='FAILED'?{failureReason:o.failureReason}:{}),provider:null,replayed:false});}
    throw Error('unexpected '+op);}};
  const provider={mode:'TEST',async changePlan(r){asked.push(r);if(answer instanceof Error)throw answer;return answer;}};
  const svc=new SaasScheduleBillingService(billing,provider),input={toOfferId:to,expectedRecurringTotalMinor:24900};
  answer={outcome:'APPLIED',changeKey:changeId,invoiceReference:null,proratedAmountMinor:null,changedAt:'2031-01-01T00:00:00.500Z'};
  const done=await svc.changePlan('verified-purchaser',school,input,K());
  assert.equal(done.change.status,'APPLIED');assert.equal('mode' in asked[0],false);assert.equal(asked[0].toBasePriceMinor,24900);
  assert.deepEqual(JSON.parse(sent.find(x=>x[0]==='completePlanChange')[1][3]),{status:'APPLIED',changedAt:'2031-01-01T00:00:00.500Z',invoiceReference:null,proratedAmountMinor:null});
  const {PaymentProviderError}=require('../dist/payments/payment-provider.js');
  answer=new PaymentProviderError('FAILED','CHANGED_BEFORE_PROVIDER');
  assert.equal((await svc.changePlan('verified-purchaser',school,input,K())).change.failureReason,'CHANGED_BEFORE_PROVIDER');
  answer=new PaymentProviderError('PRE_SEND','INVALID_REQUEST');
  assert.equal((await svc.changePlan('verified-purchaser',school,input,K())).change.failureReason,'PROVIDER_REJECTED');
  answer=new PaymentProviderError('UNKNOWN','PROVIDER_UNKNOWN');sent.length=0;
  await assert.rejects(()=>svc.changePlan('verified-purchaser',school,input,K()),e=>e.getResponse().code==='SAAS_SCHEDULE_PROVIDER_UNAVAILABLE');
  assert.equal(sent.some(x=>x[0]==='completePlanChange'),false);
  for(const bad of [{...input,expectedRecurringTotalMinor:'24900'},{...input,toOfferId:'x'},{...input,extra:1},{toOfferId:to}])
    await assert.rejects(()=>svc.changePlan('verified-purchaser',school,bad,K()),e=>e.getResponse().code==='INVALID_SAAS_INPUT');
  answer={outcome:'APPLIED',changeKey:changeId,invoiceReference:null,proratedAmountMinor:null,changedAt:null};sent.length=0;
  assert.equal((await svc.resumePlanChange('second-owner',school,changeId)).change.status,'APPLIED');
  assert.deepEqual(sent.map(x=>x[0]),['resumePlanChange','completePlanChange']);
  await assert.rejects(()=>svc.resumePlanChange('second-owner',school,K()),e=>e.getResponse().code==='SAAS_UNAVAILABLE');
  // An instruction with another shape, a higher price or another change's key is never sent.
  for(const bad of [{...instruction,extra:1},{...instruction,toBasePriceMinor:60000},{...instruction,prorate:true},{...instruction,changeKey:K()}]){
    provided=bad;asked.length=0;
    await assert.rejects(()=>svc.changePlan('verified-purchaser',school,input,K()),e=>e.getResponse().code==='SAAS_UNAVAILABLE');assert.equal(asked.length,0);
  }
  provided=instruction;
  const live=new SaasScheduleBillingService(billing,{...provider,mode:'LIVE'});asked.length=0;
  await assert.rejects(()=>live.changePlan('verified-purchaser',school,input,K()),e=>e.getResponse().code==='SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH');assert.equal(asked.length,0);
});
