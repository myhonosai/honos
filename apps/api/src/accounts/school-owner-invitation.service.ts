import { BadRequestException, ForbiddenException, HttpException, Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { accountClosed, accountUuid, validateOwnerInvitation, validateOwnerInvitationInput, validateOwnerInvitationAcceptance, validateOwnerAccountReceipt,
  validateOwnerInvitationEmailInput, validateOwnerInvitationEmailReceipt, type OwnerInvitationEmailDelivery, type OwnerInvitationEmailInput } from '@hon/contracts';
import { COMMUNICATION_PROVIDER_ADAPTERS, CommunicationProviderError, type CommunicationProviderAdapter } from '../communication/delivery/communication-provider.js';
import { familyInviteOrigin } from './family-invitation-email.js';
import { ownerInvitationEmail } from './owner-invitation-email.js';
import { cookieValue, HON_SESSION_COOKIE, sessionConfig, verifySession } from '@hon/auth';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { SchoolAccountRateLimit } from './school-account-rate-limit.js';
@Injectable()
export class SchoolOwnerInvitationService {
  private readonly rateLimit = new SchoolAccountRateLimit();
  constructor(private readonly database: RuntimeDatabaseService,
    @Optional() @Inject(COMMUNICATION_PROVIDER_ADAPTERS) private readonly adapters: readonly CommunicationProviderAdapter[] = []) {}
  /**
   * HQ "Email the invitation": HON emails one PENDING owner invitation's link. Authority, the invitation and the only
   * address used come from the HQ-owner invitation read (0204), never from the request; the token is held for this one
   * send and never stored. Nothing is read or sent while email sending is off (no READY adapter or no public origin).
   */
  async email(req: HonRequest, raw: unknown, key: unknown) {
    let input: OwnerInvitationEmailInput;
    try { accountUuid(key); input=validateOwnerInvitationEmailInput(raw); } catch { throw new BadRequestException({code:'ACCOUNT_INPUT_INVALID'}); }
    // An invitation email shares the invite budget: both start something for a person outside HON.
    this.admit(req,'invite');
    const adapter=this.adapters.find(candidate=>candidate.channel==='EMAIL'&&candidate.readiness()==='READY');
    const origin=familyInviteOrigin(process.env.HON_PUBLIC_ORIGIN);
    if(!adapter||!origin) throw new HttpException({code:'ACCOUNT_EMAIL_OFF',outcome:'NOT_SUBMITTED'},503);
    const data=await this.run('list',[req.honIdentity!.externalSubject,input.schoolId]);
    if(!Array.isArray(data)||data.length>50) throw new ServiceUnavailableException({code:'ACCOUNT_UNAVAILABLE'});
    const invitation=data.map(validateOwnerInvitation).find(i=>i.invitationId===input.invitationId);
    if(!invitation||invitation.status!=='PENDING'||Date.parse(invitation.expiresAt)<=Date.now()) throw new HttpException({code:'ACCOUNT_UNAVAILABLE'},404);
    const mail=ownerInvitationEmail({origin,invitationId:invitation.invitationId,token:input.token,expiresAt:invitation.expiresAt});
    let delivery: OwnerInvitationEmailDelivery='SENT'; let timer: NodeJS.Timeout|undefined;
    try {
      await Promise.race([
        adapter.send({deliveryId:key as string,messageId:invitation.invitationId,organizationId:invitation.organizationId,schoolId:invitation.schoolId,channel:'EMAIL',
          recipientAddress:invitation.email,content:mail.text,html:mail.html,subject:mail.subject,schoolName:'HON OS',attempt:1,purpose:'ACCOUNT'}),
        new Promise<never>((_,reject)=>{ timer=setTimeout(()=>reject(new CommunicationProviderError('UNKNOWN')),20_000); }),
      ]);
    } catch (error) {
      delivery=error instanceof CommunicationProviderError&&error.outcome!=='UNKNOWN'?'NOT_SENT':'UNKNOWN';
    } finally { if(timer) clearTimeout(timer); }
    return validateOwnerInvitationEmailReceipt({invitationId:invitation.invitationId,email:invitation.email,delivery});
  }
  private admit(req: HonRequest, operation: 'invite'|'revoke'|'accept'|'list') {
    const wait = this.rateLimit.admit(req.honIdentity!.externalSubject, operation);
    if (wait) {
      req.res?.setHeader('Retry-After', String(wait));
      throw new HttpException({code:'ACCOUNT_RATE_LIMITED',outcome:'NOT_SUBMITTED',retryAfterSeconds:wait},429);
    }
  }
  private async run(operation: 'invite'|'revoke'|'accept'|'list', args: (string|null)[]): Promise<unknown> {
    try { return await this.database.callSchoolAccount(operation,args); }
    catch (e) {
      const code=(e as {code?:string}).code;
      if(code==='42501') throw new ForbiddenException({code:'ACCOUNT_FORBIDDEN'});
      if(code==='P0002') throw new HttpException({code:'ACCOUNT_UNAVAILABLE'},404);
      if(code==='23505'||code==='23514'||code==='40001') throw new HttpException({code:code==='23514'?'ACCOUNT_REVIEW_REQUIRED':'ACCOUNT_CONFLICT'},409);
      if(code==='22023'||code==='22P02') throw new BadRequestException({code:'ACCOUNT_INPUT_INVALID'});
      throw new ServiceUnavailableException({code:'ACCOUNT_UNAVAILABLE',outcome:'UNKNOWN_OR_RETRY_REQUIRED'});
    }
  }
  async command(req: HonRequest, operation: 'invite'|'revoke'|'accept', raw: unknown, key: unknown) {
    let input: object; let subject=req.honIdentity!.externalSubject; let email: string|null=null;
    try {
      accountUuid(key);
      if(operation==='invite') { const {token,...rest}=validateOwnerInvitationInput(raw); input={...rest,tokenHash:createHash('sha256').update(token).digest('hex')}; }
      else if(operation==='revoke') { const o=accountClosed(raw,['invitationId']); input={invitationId:accountUuid(o.invitationId)}; }
      else { const {token,...rest}=validateOwnerInvitationAcceptance(raw); input={...rest,tokenHash:createHash('sha256').update(token).digest('hex')}; }
    } catch { throw new BadRequestException({code:'ACCOUNT_INPUT_INVALID'}); }
    if(operation==='accept') {
      const config=sessionConfig();
      // Reuse the verified HON session; no email, subject, role or organization comes from the body.
      const proof=verifySession(cookieValue(req.headers.cookie,HON_SESSION_COOKIE)!,config);
      if(config.mode!=='OIDC'||proof.emailVerified!==true||!proof.email||proof.externalSubject!==subject) throw new ForbiddenException({code:'VERIFIED_EMAIL_REQUIRED'});
      email=proof.email.toLowerCase().trim();
    }
    this.admit(req,operation);
    const data=await this.run(operation,operation==='accept'?[subject,email,JSON.stringify(input),key as string]:[subject,JSON.stringify(input),key as string]);
    return operation==='accept'?validateOwnerAccountReceipt(data):validateOwnerInvitation(data);
  }
  async list(req: HonRequest, school: string) {
    try { accountUuid(school); } catch { throw new BadRequestException({code:'ACCOUNT_INPUT_INVALID'}); }
    this.admit(req,'list');
    const data=await this.run('list',[req.honIdentity!.externalSubject,school]);
    if(!Array.isArray(data)||data.length>50) throw new ServiceUnavailableException({code:'ACCOUNT_UNAVAILABLE'});
    return data.map(validateOwnerInvitation);
  }
}
