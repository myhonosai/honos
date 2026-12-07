import { Injectable } from '@nestjs/common';
import {
  SOCIAL_ACCOUNT_CHANGE_COMMAND, SOCIAL_CONNECT_COMMAND, SOCIAL_CONNECT_COMPLETE_COMMAND, SOCIAL_POST_APPROVE_COMMAND, SOCIAL_POST_CANCEL_COMMAND,
  SOCIAL_POST_CREATE_COMMAND, SOCIAL_POST_EDIT_COMMAND, SOCIAL_POST_RESOLVE_COMMAND, SOCIAL_READ_COMMAND,
  SOCIAL_INBOX_CHANGE_COMMAND, SOCIAL_INBOX_COMMENT_COMMAND, SOCIAL_INBOX_REPLY_COMMAND, SOCIAL_INBOX_RESOLVE_COMMAND,
  SOCIAL_ADS_BUDGET_COMMAND, SOCIAL_AD_CANCEL_COMMAND, SOCIAL_AD_CREATE_COMMAND, SOCIAL_AD_OPERATION_COMMAND, SOCIAL_AD_RESOLVE_COMMAND, SOCIAL_GOOGLE_AD_CREATE_COMMAND,
  REVIEW_DRAFT_COMMAND, REVIEW_REPLY_COMMAND, REVIEW_RESOLVE_COMMAND, REVIEW_SYNC_COMMAND,
  REVIEW_REQUEST_SEND_COMMAND, REVIEW_REQUEST_SETTINGS_COMMAND, REVIEW_REQUEST_SKIP_COMMAND, GOOGLE_LEADS_SET_COMMAND,
} from '@hon/contracts';
import { MembershipActivationHumanUiGuard } from '../../billing/membership-activation-human-ui.guard.js';

/** 0347: the read is a same-origin GET; starting, completing and changing are each their own browser command. */
@Injectable()
export class SchoolSocialReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_READ_COMMAND;
}
@Injectable()
export class SchoolSocialConnectHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_CONNECT_COMMAND;
}
@Injectable()
export class SchoolSocialCompleteHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_CONNECT_COMPLETE_COMMAND;
}
@Injectable()
export class SchoolSocialChangeHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_ACCOUNT_CHANGE_COMMAND;
}

/** 0348 posts: the calendar read is a same-origin GET (the 0347 read command); each post change is its own browser command. */
@Injectable()
export class SchoolSocialPostCreateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_POST_CREATE_COMMAND;
}
@Injectable()
export class SchoolSocialPostEditHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_POST_EDIT_COMMAND;
}
@Injectable()
export class SchoolSocialPostApproveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_POST_APPROVE_COMMAND;
}
@Injectable()
export class SchoolSocialPostCancelHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_POST_CANCEL_COMMAND;
}
@Injectable()
export class SchoolSocialPostResolveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_POST_RESOLVE_COMMAND;
}

/** 0435 inbox: reads are same-origin GETs (the 0347 read command); each inbox change is its own browser command. */
@Injectable()
export class SchoolSocialInboxChangeHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_INBOX_CHANGE_COMMAND;
}
@Injectable()
export class SchoolSocialInboxReplyHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_INBOX_REPLY_COMMAND;
}
@Injectable()
export class SchoolSocialInboxResolveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_INBOX_RESOLVE_COMMAND;
}
@Injectable()
export class SchoolSocialInboxCommentHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_INBOX_COMMENT_COMMAND;
}

/** 0445 ads: the read is a same-origin GET (the 0347 read command); the cap, drafts and each Zernio operation are their own browser commands. */
@Injectable()
export class SchoolSocialAdBudgetHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_ADS_BUDGET_COMMAND;
}
@Injectable()
export class SchoolSocialAdCreateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_AD_CREATE_COMMAND;
}
/** 0453: drafting a Google Search ad is its own browser command. */
@Injectable()
export class SchoolSocialGoogleAdCreateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_GOOGLE_AD_CREATE_COMMAND;
}
@Injectable()
export class SchoolSocialAdOperationHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_AD_OPERATION_COMMAND;
}
@Injectable()
export class SchoolSocialAdCancelHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_AD_CANCEL_COMMAND;
}
@Injectable()
export class SchoolSocialAdResolveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SOCIAL_AD_RESOLVE_COMMAND;
}

/** 0734 Google reviews: the list and a draft read are same-origin GETs (the 0347 read command); each change is its own browser command. */
@Injectable()
export class SchoolReviewSyncHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = REVIEW_SYNC_COMMAND;
}
@Injectable()
export class SchoolReviewReplyHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = REVIEW_REPLY_COMMAND;
}
@Injectable()
export class SchoolReviewResolveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = REVIEW_RESOLVE_COMMAND;
}
@Injectable()
export class SchoolReviewDraftHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = REVIEW_DRAFT_COMMAND;
}

/** 0739 review requests: the read is the 0347 read command; saving settings, sending and skipping are each their own browser command. */
@Injectable()
export class SchoolReviewRequestSettingsHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = REVIEW_REQUEST_SETTINGS_COMMAND;
}
@Injectable()
export class SchoolReviewRequestSendHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = REVIEW_REQUEST_SEND_COMMAND;
}
@Injectable()
export class SchoolReviewRequestSkipHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = REVIEW_REQUEST_SKIP_COMMAND;
}

/** 0764 Google lead forms: the read is the 0347 read command; saving the webhook settings is its own browser command. */
@Injectable()
export class SchoolGoogleLeadsSetHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = GOOGLE_LEADS_SET_COMMAND;
}
