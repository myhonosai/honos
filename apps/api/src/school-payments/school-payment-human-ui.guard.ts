import { Injectable } from '@nestjs/common';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';

/** B-TUI-2 (0258): each processor-connection call is its own same-origin browser command, so none replays as another. */
@Injectable()
export class SchoolPayReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.processors.read';
}
@Injectable()
export class SchoolPayStartHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.connection.start';
}
@Injectable()
export class SchoolPayOnboardingLinkHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.connection.onboarding_link';
}
@Injectable()
export class SchoolPayFinishHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.connection.finish';
}
@Injectable()
export class SchoolPayRefreshHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.connection.refresh';
}
@Injectable()
export class SchoolPayDefaultHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.connection.default';
}
@Injectable()
export class SchoolPayDisconnectHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.connection.disconnect';
}

/** B-TUI-2 (0321): saved payment methods, one browser command per call. */
@Injectable()
export class SchoolPayMethodsReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.methods.read';
}
@Injectable()
export class SchoolPayExpiringReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.methods.expiring_read';
}
@Injectable()
export class SchoolPayMethodSetupHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.method.setup';
}
@Injectable()
export class SchoolPayMethodFinishHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.method.finish';
}
/** SQ-2 (0816): the Square card form's one-time card token for a pending setup. */
@Injectable()
export class SchoolPayMethodSquareCardHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.method.square_card';
}
@Injectable()
export class SchoolPayMethodDefaultHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.method.default';
}
@Injectable()
export class SchoolPayMethodRemoveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.method.remove';
}

/** B-TUI-2 (0322): autopay and sibling discounts, one browser command per call. */
@Injectable()
export class SchoolPayAutopayReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.read';
}
@Injectable()
export class SchoolPayDiscountReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.discount.read';
}
@Injectable()
export class SchoolPayDiscountSetHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.discount.set';
}
@Injectable()
export class SchoolPayAutopayEnrollHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.enroll';
}
@Injectable()
export class SchoolPayAutopayMethodHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.method';
}
@Injectable()
export class SchoolPayAutopayStateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.state';
}
@Injectable()
export class SchoolPayAutopayCancelHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.cancel';
}
@Injectable()
export class SchoolPayAutopayCycleHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.cycle';
}
/** B-TUI-2 (0337): charging a prepared autopay cycle and reconciling an open charge, one browser command per call. */
@Injectable()
export class SchoolPayAutopayChargeHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.charge';
}
@Injectable()
export class SchoolPayAutopayReconcileHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.reconcile';
}
@Injectable()
export class SchoolPayRetryPolicyReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.retry_policy.read';
}
@Injectable()
export class SchoolPayRetryPolicySetHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.retry_policy.set';
}
@Injectable()
export class SchoolPayFailedPaymentsReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.autopay.failed.read';
}
/** B-TUI-2 (0761): the charge review list and resolving one review, one browser command per call. */
@Injectable()
export class SchoolPayChargeReviewReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.charge_review.read';
}
@Injectable()
export class SchoolPayChargeReviewResolveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.charge_review.resolve';
}
/** 0788: the payer's card-update links, one browser command per call. */
@Injectable()
export class SchoolPayCardLinksReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.card_links.read';
}
@Injectable()
export class SchoolPayCardLinkSendHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school_pay.card_link.send';
}
