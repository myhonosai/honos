const {test}=require('node:test'),assert=require('node:assert/strict');
const c=require('@hon/contracts');

// 0717 (B0 P1): the contract mirrors hon.saas_schedule_references_valid. No provider, network or database here.
test('schedule references are tied to their provider and plan kind', () => {
  const ok=(p,i,a,s,sc)=>c.saasScheduleReferencesValid(p,i,a,s,sc);
  assert.equal(ok('STRIPE_SIMULATED','MONTHLY','fake_a','fake_s','fake_sc'),true);
  assert.equal(ok('STRIPE_SIMULATED','MONTHLY','cus_A1','sub_A1','sub_sched_A1'),false);
  for (const i of ['MONTHLY','ANNUAL']) assert.equal(ok('STRIPE',i,'cus_A1','sub_A1','sub_sched_A1'),true);
  assert.equal(ok('STRIPE','MONTHLY','fake_a','sub_A1','sub_sched_A1'),false);
  assert.equal(ok('STRIPE','MONTHLY','cus_A1','sub_A1','sub_A1'),false);
  assert.equal(ok('STRIPE','MONTHLY','cus_A1','sub_sched_A1','sub_sched_A1'),false);
  assert.equal(ok('STRIPE','MONTHLY','cus_A1','pi_A1','pi_A1'),false);
  assert.equal(ok('STRIPE','ONE_TIME','cus_A1','pi_A1','pi_A1'),true);
  assert.equal(ok('STRIPE','ONE_TIME','cus_A1','pi_A1','pi_B1'),false);
  assert.equal(ok('STRIPE','ONE_TIME','cus_A1','sub_A1','sub_sched_A1'),false);
  assert.equal(ok('STRIPE','WEEKLY','cus_A1','sub_A1','sub_sched_A1'),false);
  assert.equal(ok('STRIPE_LIVE','MONTHLY','cus_A1','sub_A1','sub_sched_A1'),false);
  assert.equal(ok('STRIPE','MONTHLY','cus_A-1','sub_A1','sub_sched_A1'),false);
  assert.equal(ok('STRIPE','MONTHLY',null,'sub_A1','sub_sched_A1'),false);
  assert.deepEqual([...c.SAAS_SCHEDULE_PROVIDERS],['STRIPE_SIMULATED','STRIPE']);
});
