import { useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { URL_2 } from '@/config/urls';

// A positive variance (requested - accounted) is money that was not spent and has
// to be returned. Submitting then needs the deposit receipt; the server enforces
// the same rule. Anything under half a shilling counts as zero (rounding).
export const VARIANCE_EPSILON = 0.5;
export const needsVarianceReceipt = (variance: number) => Number(variance) > VARIANCE_EPSILON;

const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
const RECEIPT_ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.heic';

const formatMoney = (n: number) =>
  new Intl.NumberFormat('en-UG', { style: 'currency', currency: 'UGX', maximumFractionDigits: 0 }).format(n || 0);

interface Props {
  open: boolean;
  varianceAmount: number;
  /** Receipt already on file (e.g. uploaded with an earlier submission). */
  existingName?: string | null;
  submitting?: boolean;
  submitLabel?: string;
  onCancel: () => void;
  /** Called with the newly picked file, or null to keep the receipt already on file. */
  onConfirm: (file: File | null) => void;
}

export function VarianceReceiptDialog({
  open,
  varianceAmount,
  existingName,
  submitting = false,
  submitLabel = 'Submit Accountability',
  onCancel,
  onConfirm,
}: Props) {
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    if (open) setFile(null);
  }, [open]);

  const handleFile = (picked: File | null) => {
    if (!picked) return setFile(null);
    if (picked.size > RECEIPT_MAX_BYTES) {
      toast.error('The deposit receipt must not be larger than 5 MB.');
      return;
    }
    if (!RECEIPT_ACCEPT.split(',').some((ext) => picked.name.toLowerCase().endsWith(ext))) {
      toast.error('The deposit receipt must be a PDF or an image.');
      return;
    }
    setFile(picked);
  };

  const canConfirm = Boolean(file || existingName) && !submitting;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onCancel()}>
      <DialogContent className="max-w-md p-0">
        <DialogHeader className="block border-b border-slate-100 py-4 pl-5 pr-14">
          <DialogTitle className="text-base font-semibold text-slate-900">Upload the deposit receipt</DialogTitle>
          <DialogDescription className="mt-1 leading-5">
            <span className="font-semibold text-slate-700">{formatMoney(varianceAmount)}</span> of the requested amount
            was not spent and must be returned. Attach the bank deposit receipt for this balance to submit the
            accountability.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 p-5">
          <div className="space-y-1">
            <label className="text-xs font-medium text-slate-500" htmlFor="variance-receipt">
              Deposit receipt (required)
            </label>
            <div className="relative rounded-lg border border-dashed border-slate-300 p-4 text-center hover:bg-slate-50">
              <input
                id="variance-receipt"
                type="file"
                accept={RECEIPT_ACCEPT}
                className="absolute inset-0 cursor-pointer opacity-0"
                onChange={(event) => handleFile(event.target.files?.[0] ?? null)}
              />
              <div className="flex items-center justify-center gap-1.5 text-sm text-slate-600">
                <Upload size={14} />
                {file ? file.name : existingName ? 'Choose a file to replace the receipt on file' : 'Choose a file'}
              </div>
            </div>
            <p className="text-xs text-slate-400">PDF or image, not more than 5 MB.</p>
            {existingName && !file && (
              <p className="text-xs text-slate-500">
                Receipt on file:{' '}
                <a
                  href={`${URL_2}/accountability_docs/${existingName}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 underline"
                >
                  view
                </a>
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(file)}
              disabled={!canConfirm}
              className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : submitLabel}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
