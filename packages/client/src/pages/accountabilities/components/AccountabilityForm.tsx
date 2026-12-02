import { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, Trash2, Plus, History } from 'lucide-react';
import { Accountability, AccountabilityItemInput } from '../accountability';
import { GET_ACCOUNTABILITIES, SAVE_ACCOUNTABILITY } from '@/gql/accountabilities';
import { AccountabilityStatus } from '@/pages/accountabilities/accountability.ts';
import { toast } from 'sonner';
import { toFriendlyErrorMessage } from '@/utils';
import { useMutation } from '@apollo/client/react';
import { URL_2 } from '@/config/urls';
import { VarianceReceiptDialog, needsVarianceReceipt } from './VarianceReceiptDialog';
import { useAuthContext } from '@/auth';
import { ACCOUNTABILITY_DRAFT_PREFIX, clearDraft, loadDraft, saveDraft } from '@/utils/formDraftStore';

interface RequisitionItemOption {
  id: string;
  description: string;
  amount: number;
}

interface Props {
  requisitionId: string;
  requisitionItems: RequisitionItemOption[]; // items available to account for, from the parent requisition
  requestedAmount: number;                   // the requisition's total, for the variance
  existing?: Accountability | null;          // pass when editing
  onSaved: (id: string) => void;
  onCancel: () => void;
}

// Track each file slot's existing filename separately from the File object,
// so we know (a) what to show before the user picks anything, and (b) whether
// the user actually replaced it, vs. leaving it untouched.
type ItemDraft = AccountabilityItemInput & {
  invoiceExistingName?: string | null;
  proofOfPaymentExistingName?: string | null;
  receiptExistingName?: string | null;
};

function emptyItem(): ItemDraft {
  return {
    id: null,
    accountedAmount: null,
    bankCharges: null,
    description: null,
    invoice: null,
    proofOfPayment: null,
    receipt: null,
    requisitionItemId: null,
    invoiceExistingName: null,
    proofOfPaymentExistingName: null,
    receiptExistingName: null,
  };
}

type FileField = 'invoice' | 'proofOfPayment' | 'receipt';
const FILE_FIELDS: FileField[] = ['invoice', 'proofOfPayment', 'receipt'];

// What is kept in the browser while the form is unfinished. Files are kept
// separately (IndexedDB) under slot names: 'narrative', 'item-<n>-<field>'.
type DraftFields = {
  // The record's status when the draft was made; a different status now means the
  // record changed on the server (e.g. sent back for amendment) and the draft is stale.
  baseStatus: string;
  reportDate: string;
  summary: string;
  items: Omit<ItemDraft, FileField>[];
  clearedFiles: Record<number, FileField[]>;
};

const formatSavedAt = (savedAt: number) => {
  const date = new Date(savedAt);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};

const NARRATIVE_MAX_BYTES = 2 * 1024 * 1024;
const NARRATIVE_ACCEPT = '.pdf,.doc,.docx';

// Adjust this path to match wherever your backend actually serves accountability files.
const existingFileUrl = (name: string) => `${URL_2}/accountability_docs/${name}`;

const FileSlot = ({
  label,
  file,
  existingName,
  onChange,
  onClearExisting,
  accept = 'application/pdf,image/*',
}: {
  label: string;
  file: File | null;
  existingName?: string | null;
  onChange: (f: File | null) => void;
  onClearExisting?: () => void;
  accept?: string;
}) => (
  <div className="space-y-1">
    <label className="text-xs font-medium text-slate-500">{label}</label>
    <div className="relative rounded-lg border border-dashed border-slate-300 p-2 text-center hover:bg-slate-50">
      <input
        type="file"
        accept={accept}
        className="absolute inset-0 cursor-pointer opacity-0"
        onChange={(e) => onChange(e.target.files?.[0] ?? null)}
      />
      <div className="flex items-center justify-center gap-1.5 text-xs text-slate-600">
        <Upload size={13} />
        {file ? (
          file.name
        ) : existingName ? (
          <a
            href={existingFileUrl(existingName)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="text-blue-600 underline relative z-10"
          >
            {existingName}
          </a>
        ) : (
          'Upload'
        )}
      </div>
    </div>
    {existingName && !file && onClearExisting && (
      <button
        type="button"
        onClick={onClearExisting}
        className="text-xs text-red-500 hover:text-red-600"
      >
        Remove existing file
      </button>
    )}
  </div>
);

const formatUgx = (n: number) =>
  new Intl.NumberFormat('en-UG', { style: 'currency', currency: 'UGX', maximumFractionDigits: 0 }).format(n || 0);

export function AccountabilityForm({ requisitionId, requisitionItems, requestedAmount, existing, onSaved, onCancel }: Props) {
  const [save, { loading, error }] = useMutation<{
    saveAccountability: { success: boolean; message: string; accountability: { id: string } | null };
  }, { input: import('../accountability').AccountabilityInput }>(
    SAVE_ACCOUNTABILITY,
    { refetchQueries: [GET_ACCOUNTABILITIES] }
  );

  const initialReportDate = () => existing?.reportDate?.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
  const [reportDate, setReportDate] = useState(initialReportDate);
  const [summary, setSummary] = useState(existing?.summary ?? '');
  const [narrativeReport, setNarrativeReport] = useState<File | null>(null);
  const existingNarrativeName = existing?.narrativeReport || null;

  const handleNarrativeChange = (file: File | null) => {
    if (file && file.size > NARRATIVE_MAX_BYTES) {
      toast.error('The narrative report must not be larger than 2 MB.');
      return;
    }
    if (file && !NARRATIVE_ACCEPT.split(',').some((ext) => file.name.toLowerCase().endsWith(ext))) {
      toast.error('The narrative report must be a PDF or Word document.');
      return;
    }
    setNarrativeReport(file);
  };
  const initialItems = (): ItemDraft[] =>
    existing?.items?.length
      ? existing.items.map((it) => ({
          id: it.id,
          accountedAmount: it.accountedAmount,
          bankCharges: it.bankCharges,
          description: it.description,
          invoice: null,
          proofOfPayment: null,
          receipt: null,
          requisitionItemId: it.requisitionItemId,
          // Preserve what's already on file so it isn't wiped out just by opening edit mode.
          invoiceExistingName: (it as any).invoiceName ?? null,
          proofOfPaymentExistingName: (it as any).proofOfPaymentName ?? null,
          receiptExistingName: (it as any).receiptName ?? null,
        }))
      : [emptyItem()];
  const [items, setItems] = useState<ItemDraft[]>(initialItems);
  // Tracks file fields the user explicitly asked to clear (vs. simply not touching).
  const [clearedFiles, setClearedFiles] = useState<Record<number, Set<'invoice' | 'proofOfPayment' | 'receipt'>>>({});

  // ── Unfinished work kept in this browser ──────────────────────────────────
  const { currentUser } = useAuthContext();
  const draftKey = `${ACCOUNTABILITY_DRAFT_PREFIX}${currentUser?.id ?? 'anon'}:${requisitionId}:${existing?.id ?? 'new'}`;
  const baseStatus = existing?.status ?? 'new';
  const [draftReady, setDraftReady] = useState(false); // don't autosave before restoring
  const [restoredAt, setRestoredAt] = useState<number | null>(null);
  const savedToServerRef = useRef(false); // after a successful save the draft is gone for good
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const buildDraft = useCallback((): { fields: DraftFields; files: Record<string, File | null | undefined> } => {
    const files: Record<string, File | null | undefined> = { narrative: narrativeReport };
    const draftItems = items.map((item, index) => {
      const { invoice, proofOfPayment, receipt, ...rest } = item;
      files[`item-${index}-invoice`] = invoice;
      files[`item-${index}-proofOfPayment`] = proofOfPayment;
      files[`item-${index}-receipt`] = receipt;
      return rest;
    });
    return {
      fields: {
        baseStatus,
        reportDate,
        summary,
        items: draftItems,
        clearedFiles: Object.fromEntries(
          Object.entries(clearedFiles).map(([index, set]) => [index, [...set]])
        ),
      },
      files,
    };
  }, [baseStatus, reportDate, summary, items, clearedFiles, narrativeReport]);

  // What the form looks like untouched; no draft is kept while it still looks like this.
  const pristineRef = useRef<string | null>(null);
  const snapshotOf = (draft: ReturnType<typeof buildDraft>) =>
    JSON.stringify(draft.fields) + Object.values(draft.files).filter(Boolean).length;

  const persistDraft = useCallback(() => {
    if (!draftReady || savedToServerRef.current) return;
    const draft = buildDraft();
    if (pristineRef.current !== null && snapshotOf(draft) === pristineRef.current) {
      void clearDraft(draftKey);
      return;
    }
    void saveDraft(draftKey, draft.fields, draft.files);
  }, [draftReady, buildDraft, draftKey]);

  // Restore on open.
  useEffect(() => {
    let cancelled = false;
    pristineRef.current = snapshotOf(buildDraft());
    loadDraft<DraftFields>(draftKey).then((draft) => {
      if (cancelled) return;
      if (draft && draft.fields.baseStatus === baseStatus) {
        const { fields, files } = draft;
        setReportDate(fields.reportDate || initialReportDate());
        setSummary(fields.summary ?? '');
        setNarrativeReport(files.narrative ?? null);
        setItems(
          (fields.items?.length ? fields.items : [emptyItem()]).map((item, index) => ({
            ...emptyItem(),
            ...item,
            invoice: files[`item-${index}-invoice`] ?? null,
            proofOfPayment: files[`item-${index}-proofOfPayment`] ?? null,
            receipt: files[`item-${index}-receipt`] ?? null,
          }))
        );
        setClearedFiles(
          Object.fromEntries(
            Object.entries(fields.clearedFiles || {}).map(([index, list]) => [Number(index), new Set(list)])
          )
        );
        setRestoredAt(draft.savedAt);
      } else if (draft) {
        void clearDraft(draftKey); // the record changed on the server since
      }
      setDraftReady(true);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  // Autosave shortly after each change; save straight away when the tab closes
  // or the form is left (Cancel / navigating away).
  useEffect(() => {
    if (!draftReady) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(persistDraft, 600);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [draftReady, persistDraft]);

  const persistRef = useRef(persistDraft);
  persistRef.current = persistDraft;
  useEffect(() => {
    const flush = () => persistRef.current();
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush(); // form closed (Cancel or navigation)
    };
  }, []);

  const startOver = () => {
    void clearDraft(draftKey);
    setReportDate(initialReportDate());
    setSummary(existing?.summary ?? '');
    setNarrativeReport(null);
    setItems(initialItems());
    setClearedFiles({});
    setRestoredAt(null);
  };

  const updateItem = (index: number, patch: Partial<ItemDraft>) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  };

  const clearExistingFile = (index: number, field: 'invoice' | 'proofOfPayment' | 'receipt') => {
    setItems((prev) =>
      prev.map((it, i) =>
        i === index
          ? {
              ...it,
              [`${field}ExistingName`]: null,
            }
          : it
      )
    );
    setClearedFiles((prev) => {
      const next = { ...prev };
      next[index] = new Set(next[index]);
      next[index].add(field);
      return next;
    });
  };

  const addItem = () => setItems((prev) => [...prev, emptyItem()]);
  const removeItem = (index: number) => setItems((prev) => prev.filter((_, i) => i !== index));

  const totalAccounted = items.reduce((sum, it) => sum + (it.accountedAmount ?? 0) + (it.bankCharges ?? 0), 0);
  // Same calculation as the server: requested - accounted. Above zero = money to return.
  const variance = Number(requestedAmount || 0) - totalAccounted;
  const [receiptDialogOpen, setReceiptDialogOpen] = useState(false);

  const handleSubmit = async (submitStatus: AccountabilityStatus, varianceReceipt: File | null = null) => {
    const submitting = submitStatus !== 'Draft';
    // Drafts may be saved without a narrative; a submission may not.
    if (submitting && !narrativeReport && !existingNarrativeName) {
      toast.error('A narrative report is required before submitting.');
      return;
    }
    // Unspent money must be returned: ask for the deposit receipt first (unless
    // one was just picked in the dialog, or is already on file from an earlier submit).
    if (submitting && needsVarianceReceipt(variance) && !varianceReceipt && !existing?.varianceReceiptName && !receiptDialogOpen) {
      setReceiptDialogOpen(true);
      return;
    }

    const payloadItems = items.map((it, index) => {
      const cleared = clearedFiles[index] ?? new Set();
      // Only send a file field if the user picked a new file or explicitly cleared
      // the existing one. Otherwise omit it so the backend leaves it untouched.
      const {
        invoiceExistingName,
        proofOfPaymentExistingName,
        receiptExistingName,
        invoice,
        proofOfPayment,
        receipt,
        ...rest
      } = it;
      const filePatch: Partial<AccountabilityItemInput> = {};
      if (invoice || cleared.has('invoice')) filePatch.invoice = invoice;
      if (proofOfPayment || cleared.has('proofOfPayment')) filePatch.proofOfPayment = proofOfPayment;
      if (receipt || cleared.has('receipt')) filePatch.receipt = receipt;

      return {
        ...rest,
        ...filePatch,
      };
    });

    try {
      const { data } = await save({
        variables: {
          input: {
            id: existing?.id ?? null,
            requisitionId,
            reportDate,
            summary: summary || null,
            // Only sent when a new file was picked; otherwise the one on file is kept.
            ...(narrativeReport ? { narrativeReport } : {}),
            ...(varianceReceipt ? { varianceReceipt } : {}),
            status: submitStatus,
            items: payloadItems,
          },
        },
      });
      const savedId = data?.saveAccountability.accountability?.id;
      if (savedId) {
        // Safely on the server now: drop the browser copy and stop autosaving.
        savedToServerRef.current = true;
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        await clearDraft(draftKey);
        setReceiptDialogOpen(false);
        toast.success(data?.saveAccountability.message || 'Accountability saved.');
        onSaved(savedId);
      }
    } catch (err) {
      const message = toFriendlyErrorMessage(err, 'Unable to save this accountability. Please try again.');
      // The server found a balance to return that the form didn't (e.g. the
      // requisition amount changed): ask for the receipt instead of failing.
      if (submitting && /deposit receipt/i.test(message) && !varianceReceipt) {
        setReceiptDialogOpen(true);
        return;
      }
      toast.error(message);
    }
  };

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); handleSubmit('Pending'); }}
      className="space-y-6"
    >
      {restoredAt && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
          <p className="flex items-center gap-1.5 text-sm text-blue-800">
            <History size={14} className="shrink-0" />
            Restored your unsaved work from {formatSavedAt(restoredAt)}.
          </p>
          <button
            type="button"
            onClick={startOver}
            className="rounded-md px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
          >
            Start over
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1">
          <label className="text-sm font-medium text-slate-700">Report Date</label>
          <input
            type="date"
            value={reportDate}
            onChange={(e) => setReportDate(e.target.value)}
            required
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="space-y-1">
          <label className="text-sm font-medium text-slate-700">Summary</label>
          <input
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Brief summary of this accountability"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      <div className="space-y-1">
        <FileSlot
          label="Narrative Report (required to submit)"
          file={narrativeReport}
          existingName={existingNarrativeName}
          onChange={handleNarrativeChange}
          accept={NARRATIVE_ACCEPT}
        />
        <p className="text-xs text-slate-400">PDF or Word document, not more than 2 MB.</p>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Items</h3>
          {/* <button type="button" onClick={addItem} className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-700">
            <Plus size={14} /> Add item
          </button> */}
        </div>

        {items.map((item, index) => {
          const linked = requisitionItems.find((ri) => ri.id === item.requisitionItemId);
          return (
            <div key={index} className="space-y-3 rounded-lg border border-slate-200 p-3">
              <div className="flex items-start gap-3">
                <select
                  value={item.requisitionItemId ?? ''}
                  onChange={(e) => {
                    const ri = requisitionItems.find((r) => r.id === e.target.value);
                    updateItem(index, {
                      requisitionItemId: e.target.value || null,
                      description: ri?.description ?? item.description,
                    });
                  }}
                  required
                  className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm"
                >
                  <option value="">Link to requisition item</option>
                  {requisitionItems.map((ri) => (
                    <option key={ri.id} value={ri.id}>{ri.description}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => removeItem(index)}
                  className="rounded-lg p-2 text-red-500 hover:bg-red-50"
                  aria-label="Remove item"
                >
                  <Trash2 size={16} />
                </button>
              </div>

              {/* <input
                value={item.description ?? ''}
                onChange={(e) => updateItem(index, { description: e.target.value })}
                placeholder="Item description"
                required
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              /> */}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-500">Accounted Amount (UGX)</label>
                  <input
                    type="number"
                    min={0}
                    value={item.accountedAmount ?? ''}
                    onChange={(e) => updateItem(index, { accountedAmount: e.target.value ? Number(e.target.value) : null })}
                    required
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-500">Bank Charges (UGX)</label>
                  <input
                    type="number"
                    min={0}
                    value={item.bankCharges ?? ''}
                    onChange={(e) => updateItem(index, { bankCharges: e.target.value ? Number(e.target.value) : null })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <FileSlot
                  label="Invoice"
                  file={item.invoice ?? null}
                  existingName={item.invoiceExistingName}
                  onChange={(f) => updateItem(index, { invoice: f })}
                  onClearExisting={() => clearExistingFile(index, 'invoice')}
                />
                <FileSlot
                  label="Proof of Payment"
                  file={item.proofOfPayment ?? null}
                  existingName={item.proofOfPaymentExistingName}
                  onChange={(f) => updateItem(index, { proofOfPayment: f })}
                  onClearExisting={() => clearExistingFile(index, 'proofOfPayment')}
                />
                <FileSlot
                  label="Receipt"
                  file={item.receipt ?? null}
                  existingName={item.receiptExistingName}
                  onChange={(f) => updateItem(index, { receipt: f })}
                  onClearExisting={() => clearExistingFile(index, 'receipt')}
                />
              </div>

              {linked && (
                <p className="text-xs text-slate-400">
                  Requisitioned: {new Intl.NumberFormat('en-UG', { style: 'currency', currency: 'UGX', maximumFractionDigits: 0 }).format(linked.amount)}
                </p>
              )}
            </div>
          );
        })}
        <div className="flex items-center justify-between">
          {/* <h3 className="text-sm font-semibold text-slate-900">Items</h3> */}
          {/* <button type="button" onClick={addItem} className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-700"> */}
          <button type="button" onClick={addItem} className="flex items-center gap-1 rounded-lg bg-blue-400 px-6 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            <Plus size={14} /> Add item
          </button>
        </div>
      </div>

      <div className="space-y-2 rounded-lg bg-slate-50 px-4 py-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-600">Total Accounted</span>
          <span className="text-base font-semibold text-slate-900">{formatUgx(totalAccounted)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-slate-600">Variance (requested − accounted)</span>
          <span className={`text-base font-semibold ${variance < 0 ? 'text-red-600' : 'text-blue-500'}`}>{formatUgx(variance)}</span>
        </div>
        {needsVarianceReceipt(variance) && (
          <p className="text-xs text-amber-700">
            {formatUgx(variance)} was not spent. You'll be asked for the bank deposit receipt for this balance when you submit.
          </p>
        )}
      </div>

      {error && <p className="text-sm text-red-600">{error.message}</p>}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium">
          Cancel
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => handleSubmit('Draft')}
          className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          Save Draft
        </button>
        <button
          type="submit"
          disabled={loading || receiptDialogOpen}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? 'Submitting...' : 'Submit'}
        </button>
      </div>
      <VarianceReceiptDialog
        open={receiptDialogOpen}
        varianceAmount={variance}
        existingName={existing?.varianceReceiptName}
        submitting={loading}
        submitLabel={existing?.status === 'Amend' ? 'Resubmit Accountability' : 'Submit Accountability'}
        onCancel={() => setReceiptDialogOpen(false)}
        onConfirm={(file) => handleSubmit('Pending', file)}
      />
    </form>
  );
}
