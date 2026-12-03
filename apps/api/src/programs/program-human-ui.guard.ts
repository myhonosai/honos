import { BadRequestException, ConflictException, Injectable, type ExecutionContext } from '@nestjs/common';
import { PROGRAM_COMMANDS, validateProgramVersionInput, validateReorderProgramsInput, validateUpdateProgramInput } from '@hon/contracts';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { CurriculumHumanUiGuard } from '../curriculum/curriculum-human-ui.guard.js';

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Program update/archive/restore/reorder: a same-origin human command (fixed X-HON-Human-Command, JSON, Origin), a UUID
 * Idempotency-Key, no query selectors, and a closed body. Identity and school authority are checked by the controller.
 */
abstract class ProgramCommandGuard extends CurriculumHumanUiGuard {
  protected abstract validate(body: unknown): void;
  override canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<HonRequest>();
    context.switchToHttp().getResponse().setHeader('Cache-Control', 'private, no-store');
    if (Object.keys(req.query ?? {}).length || req.originalUrl?.includes('?')) throw new BadRequestException({ code: 'PROGRAM_SELECTORS_NOT_ACCEPTED' });
    super.canActivate(context);
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !KEY.test(key)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    try { this.validate(req.body); } catch { throw new BadRequestException({ code: 'INVALID_PROGRAM_INPUT' }); }
    return true;
  }
}
@Injectable() export class ProgramUpdateGuard extends ProgramCommandGuard {
  protected override readonly command = PROGRAM_COMMANDS.update;
  protected validate(body: unknown): void { validateUpdateProgramInput(body); }
}
@Injectable() export class ProgramArchiveGuard extends ProgramCommandGuard {
  protected override readonly command = PROGRAM_COMMANDS.archive;
  protected validate(body: unknown): void { validateProgramVersionInput(body); }
}
@Injectable() export class ProgramRestoreGuard extends ProgramCommandGuard {
  protected override readonly command = PROGRAM_COMMANDS.restore;
  protected validate(body: unknown): void { validateProgramVersionInput(body); }
}
@Injectable() export class ProgramReorderGuard extends ProgramCommandGuard {
  protected override readonly command = PROGRAM_COMMANDS.reorder;
  protected validate(body: unknown): void { validateReorderProgramsInput(body); }
}
