import { Body, Controller, Get, Headers, HttpCode, Injectable, Param, Post, Req, UseGuards, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { PERSON_RECORD_HUMAN_COMMAND } from '@hon/contracts';
import { assertSchoolAccountHumanRequest } from '../accounts/school-staff-invitation.controller.js';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { SchoolPersonRecordService } from './school-person-record.service.js';

/** Same-origin human browser requests only, with their own command header for the edit; the database re-checks the school. */
@Injectable()
export class SchoolPersonRecordHumanGuard implements CanActivate {
  canActivate(c: ExecutionContext) { return assertSchoolAccountHumanRequest(c, PERSON_RECORD_HUMAN_COMMAND); }
}

@Controller() @UseGuards(SchoolPersonRecordHumanGuard, HonIdentityGuard)
export class SchoolPersonRecordController {
  constructor(private readonly people: SchoolPersonRecordService) {}
  @Get('school/schools/:schoolId/people/:personId')
  read(@Req() r: HonRequest, @Param('schoolId') s: string, @Param('personId') p: string) { return this.people.read(r, s, p).then(data => ({ data })); }
  @Post('school/people/update') @HttpCode(200)
  update(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.people.update(r, b, k).then(data => ({ data })); }
  @Get('school/schools/:schoolId/people/:personId/details')
  readDetails(@Req() r: HonRequest, @Param('schoolId') s: string, @Param('personId') p: string) { return this.people.readDetails(r, s, p).then(data => ({ data })); }
  @Post('school/people/details') @HttpCode(200)
  updateDetails(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.people.updateDetails(r, b, k).then(data => ({ data })); }
  @Get('school/schools/:schoolId/people/:personId/work')
  readWork(@Req() r: HonRequest, @Param('schoolId') s: string, @Param('personId') p: string) { return this.people.readWork(r, s, p).then(data => ({ data })); }
  @Post('school/people/notes') @HttpCode(200)
  changeNote(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.people.changeNote(r, b, k).then(data => ({ data })); }
  @Post('school/people/tasks') @HttpCode(200)
  changeTask(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.people.changeTask(r, b, k).then(data => ({ data })); }
  /** 0769: assign an open task to a staff member of the school (or clear it); a new assignee gets one task email. */
  @Post('school/people/tasks/assign') @HttpCode(200)
  assignTask(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.people.assignTask(r, b, k).then(data => ({ data })); }
  @Post('school/people/birth-date') @HttpCode(200)
  updateBirthDate(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.people.updateBirthDate(r, b, k).then(data => ({ data })); }
}
