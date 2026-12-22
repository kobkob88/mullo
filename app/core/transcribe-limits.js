export const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
export const MAX_JOB_AUDIO_BYTES = 44 * 1024 * 1024;

export const TOO_LARGE_CODE = 'too_large';
export const tooLargeMessage = (maxBytes = MAX_JOB_AUDIO_BYTES) => `Too long to transcribe (over about ${maxBytes > MAX_AUDIO_BYTES ? 3 : 2} hours). The recording is kept here.`;
export const TOO_LARGE_MESSAGE = tooLargeMessage();

export const tooLargeError = (maxBytes = MAX_JOB_AUDIO_BYTES) => Object.assign(new Error(tooLargeMessage(maxBytes)), { code: TOO_LARGE_CODE });
