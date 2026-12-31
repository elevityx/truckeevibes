import { describe, expect, it, vi } from 'vitest';
import type { FinalizeResult, SubmitResult } from '@/lib/data/submissions';
import type { OrganizerIntakeBody } from '@/lib/submissions/payload';
import { emptyRetryState } from '@/lib/submissions/intakeHandle';
import { runOrganizerIntakeFlow, type IntakeFlowDeps } from '@/lib/submissions/intakeFlow';

const ID = '11111111-1111-4111-8111-111111111111';
const SID = 'aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee';

const baseBody: OrganizerIntakeBody = {
  client_request_id: ID,
  turnstile_token: 'tok',
  kind: 'event',
  title: 'Show',
};

function okPending(): SubmitResult {
  return { ok: true, submissionId: SID, status: 'pending' };
}

function okUploading(overrides: Partial<Extract<SubmitResult, { ok: true }>> = {}): SubmitResult {
  return {
    ok: true,
    submissionId: SID,
    status: 'uploading',
    finalizeToken: 'abc123',
    uploads: [{ path: 'submission-uploads/x/1', token: 'up-tok' }],
    ...overrides,
  };
}

function deps(overrides: Partial<IntakeFlowDeps>): IntakeFlowDeps {
  return {
    submit: vi.fn(),
    upload: vi.fn().mockResolvedValue('ok'),
    finalize: vi.fn().mockResolvedValue({ ok: true, status: 'pending' }),
    ...overrides,
  };
}

describe('runOrganizerIntakeFlow', () => {
  it('text-only create pending is success', async () => {
    const d = deps({ submit: vi.fn().mockResolvedValue(okPending()) });
    const out = await runOrganizerIntakeFlow({ body: baseBody, files: [], retry: emptyRetryState() }, d);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.submissionId).toBe(SID);
    expect(d.finalize).not.toHaveBeenCalled();
  });

  it('does not treat replay uploading without upload tokens as success', async () => {
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, submissionId: SID, status: 'uploading', replay: true })
      .mockResolvedValueOnce({
        ok: true,
        submissionId: SID,
        status: 'uploading',
        replay: true,
        finalizeToken: 'fresh',
        uploads: [{ path: 'submission-uploads/x/1', token: 'up-tok' }],
      });
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'a.jpg', { type: 'image/jpeg' });
    const d = deps({
      submit,
      finalize: vi.fn().mockResolvedValue({ ok: true, status: 'pending' } satisfies FinalizeResult),
    });
    const out = await runOrganizerIntakeFlow({ body: baseBody, files: [file], retry: emptyRetryState() }, d);
    expect(out.ok).toBe(true);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]![0]).toMatchObject({ refresh_uploads: true, client_request_id: ID });
  });

  it('preserves uploaded slots and files across upload retry', async () => {
    const upload = vi
      .fn()
      .mockResolvedValueOnce('ok')
      .mockResolvedValueOnce('fail');
    const uploads = [
      { path: 'submission-uploads/x/1', token: 't1' },
      { path: 'submission-uploads/x/2', token: 't2' },
    ];
    const created = {
      ok: true as const,
      submissionId: SID,
      status: 'uploading' as const,
      finalizeToken: 'fin',
      uploads,
    };
    const d = deps({
      submit: vi.fn().mockResolvedValue(created),
      upload,
    });
    const files = [
      new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' }),
      new File([new Uint8Array(2)], 'b.jpg', { type: 'image/jpeg' }),
    ];
    const first = await runOrganizerIntakeFlow({ body: baseBody, files, retry: emptyRetryState() }, d);
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.code).toBe('upload');
      expect(first.retry.uploadedPaths).toEqual([uploads[0]!.path]);
      expect(first.retry.handle?.finalizeToken).toBe('fin');
    }
    const callsAfterFirst = upload.mock.calls.length;
    upload.mockResolvedValueOnce('ok');
    const second = await runOrganizerIntakeFlow({ body: baseBody, files, retry: first.ok ? emptyRetryState() : first.retry }, d);
    expect(second.ok).toBe(true);
    expect(upload.mock.calls.length - callsAfterFirst).toBe(1);
    expect(upload.mock.calls[upload.mock.calls.length - 1]![2]).toBe(files[1]);
    expect(d.submit).toHaveBeenCalledTimes(1);
  });

  it('reuses stored handle without re-creating', async () => {
    const submit = vi.fn();
    const stored = {
      handle: {
        submissionId: SID,
        finalizeToken: 'fin',
        uploads: [{ path: 'submission-uploads/x/1', token: 't1' }],
      },
      uploadedPaths: ['submission-uploads/x/1'],
    };
    const d = deps({ submit, finalize: vi.fn().mockResolvedValue({ ok: true, status: 'pending' }) });
    const file = new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' });
    const out = await runOrganizerIntakeFlow({ body: baseBody, files: [file], retry: stored }, d);
    expect(out.ok).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(d.upload).not.toHaveBeenCalled();
  });

  it('retries finalize after ambiguous network then accepts explicit pending replay', async () => {
    const finalize = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'network' })
      .mockResolvedValueOnce({ ok: false, code: 'unavailable' });
    const submit = vi
      .fn()
      .mockResolvedValueOnce(okUploading())
      .mockResolvedValueOnce({ ok: true, submissionId: SID, status: 'pending', replay: true });
    const file = new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' });
    const d = deps({ submit, finalize });
    const out = await runOrganizerIntakeFlow({ body: baseBody, files: [file], retry: emptyRetryState() }, d);
    expect(out.ok).toBe(true);
    expect(finalize).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it('refreshes finalize token on bad_token after uploads', async () => {
    const finalize = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'bad_token' })
      .mockResolvedValueOnce({ ok: true, status: 'pending' });
    const submit = vi
      .fn()
      .mockResolvedValueOnce(okUploading({ finalizeToken: 'old' }))
      .mockResolvedValueOnce(
        okUploading({
          replay: true,
          finalizeToken: 'new',
          uploads: [{ path: 'submission-uploads/x/1', token: 't-new' }],
        }),
      );
    const file = new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' });
    const d = deps({ submit, finalize });
    const out = await runOrganizerIntakeFlow({ body: baseBody, files: [file], retry: emptyRetryState() }, d);
    expect(out.ok).toBe(true);
    expect(submit.mock.calls[1]![0]).toMatchObject({ refresh_uploads: true });
    expect(finalize).toHaveBeenLastCalledWith(SID, 'new');
  });

  it('fails when refresh after lost response still returns uploading without tokens', async () => {
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, submissionId: SID, status: 'uploading', replay: true })
      .mockResolvedValueOnce({ ok: true, submissionId: SID, status: 'uploading', replay: true });
    const d = deps({ submit });
    const out = await runOrganizerIntakeFlow(
      { body: baseBody, files: [new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' })], retry: emptyRetryState() },
      d,
    );
    expect(out).toEqual({ ok: false, code: 'unavailable', retry: emptyRetryState() });
  });

  it('says when the server refused a photo, and when the receipt is too old', async () => {
    const file = new File([new Uint8Array(1)], 'a.jpg', { type: 'image/jpeg' });
    const refused = deps({ submit: vi.fn().mockResolvedValue(okUploading()), finalize: vi.fn().mockResolvedValue({ ok: false, code: 'bad_upload' }) });
    expect(await runOrganizerIntakeFlow({ body: baseBody, files: [file], retry: emptyRetryState() }, refused)).toMatchObject({ ok: false, code: 'photo' });
    const old = deps({
      submit: vi.fn().mockResolvedValueOnce(okUploading()).mockResolvedValueOnce({ ok: false, code: 'expired' }),
      finalize: vi.fn().mockResolvedValue({ ok: false, code: 'bad_token' }),
    });
    expect(await runOrganizerIntakeFlow({ body: baseBody, files: [file], retry: emptyRetryState() }, old)).toMatchObject({ ok: false, code: 'expired' });
  });
});
