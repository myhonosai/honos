// 0783 proofs only: sets the HQ owner's live tuition setting directly as the disposable fixture's table owner, with the
// row's guard trigger paused inside one transaction. The owner command itself (a live HQ owner, the exact confirmation,
// the version and an authorization) is proved in the 0782/0783 schedule live-mode proof. Nothing here talks to Stripe.
export async function setTuitionSwitch(sql, status, principal = null) {
  await sql('BEGIN');
  try {
    await sql('ALTER TABLE hon.saas_live_payment_program DISABLE TRIGGER USER');
    if (status === 'LIVE') await sql("UPDATE hon.saas_live_payment_program SET tuition_status='LIVE',authorization_reference='ST OWNER OK',changed_by_principal_id=$1 WHERE program_id=1", [principal]);
    else await sql("UPDATE hon.saas_live_payment_program SET tuition_status='OFF',authorization_reference=CASE WHEN status='LIVE' THEN authorization_reference END,changed_by_principal_id=CASE WHEN status='LIVE' THEN changed_by_principal_id END WHERE program_id=1");
    await sql('ALTER TABLE hon.saas_live_payment_program ENABLE TRIGGER USER');
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
}
