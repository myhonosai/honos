import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isAgentLiveAgent } from '@hon/contracts';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { AgentLiveService, type AgentLiveContext } from './agent-live.service.js';

/** Start and renew carry no fields: everything about the call comes from the session and the database. */
function emptyBody(input: unknown): void {
  if (input === undefined || (input !== null && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0)) return;
  throw new BadRequestException({ code: 'VALIDATION_FAILED' });
}

/** 0742 L2: reading, starting, renewing and ending a live call are each their own same-origin browser command. */
@Injectable() export class AgentLiveReadHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = 'agent.live.read'; }
@Injectable() export class AgentLiveStartHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = 'agent.live.start'; }
@Injectable() export class AgentLiveRenewHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = 'agent.live.renew'; }
@Injectable() export class AgentLiveEndHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = 'agent.live.end'; }

/**
 * Gemini Live calls with HON and the analysts. Route identifiers are never authority: the scope comes from the verified
 * session (the agent's own switch at this school, 0635), and the database re-proves the agent, the school's live call
 * add-on, every S4 spend control and the minute limits before any token is made. The plan lock (ai.workforce, or
 * assistant.ordinary for HON) applies to every route under agents/:agentKey.
 */
@Controller('organizations/:organizationId/schools/:schoolId/agents/:agentKey/live')
@UseGuards(HonIdentityGuard)
export class AgentLiveController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly live: AgentLiveService) {}

  @Get() @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AgentLiveReadHumanUiGuard)
  async status(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('agentKey') agent: string,
    @Headers('idempotency-key') k: string | undefined, @Req() r: HonRequest) {
    if (k !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const context = await this.context(r, o, s, agent);
    return { data: await this.live.status(context, agent), meta: { requestId: context.requestId } };
  }

  @Post() @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AgentLiveStartHumanUiGuard)
  async start(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('agentKey') agent: string,
    @Headers('idempotency-key') k: string | undefined, @Body() input: unknown, @Req() r: HonRequest) {
    emptyBody(input);
    const context = await this.context(r, o, s, agent);
    return { data: await this.live.start(context, agent, k?.trim()), meta: { requestId: context.requestId } };
  }

  @Post(':sessionId/renew') @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AgentLiveRenewHumanUiGuard)
  async renew(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('agentKey') agent: string,
    @Param('sessionId', new ParseUUIDPipe()) id: string, @Body() input: unknown, @Req() r: HonRequest) {
    emptyBody(input);
    const context = await this.context(r, o, s, agent);
    return { data: await this.live.renew(context, agent, id), meta: { requestId: context.requestId } };
  }

  @Post(':sessionId/end') @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AgentLiveEndHumanUiGuard)
  async end(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('agentKey') agent: string,
    @Param('sessionId', new ParseUUIDPipe()) id: string, @Body() input: unknown, @Req() r: HonRequest) {
    const context = await this.context(r, o, s, agent);
    return { data: await this.live.end(context, agent, id, input), meta: { requestId: context.requestId } };
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, agent: string): Promise<AgentLiveContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    if (Object.keys(request.query ?? {}).length || !isAgentLiveAgent(agent)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, `ai.agent.${agent}.use`);
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) throw new ForbiddenException({ code: 'AGENT_LIVE_FORBIDDEN' });
    return { ...scope, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: randomUUID(), externalSubject: identity.externalSubject };
  }
}
