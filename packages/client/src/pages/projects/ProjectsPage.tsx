import { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, CircleCheck, History, LoaderCircle, Lock, MoreVertical, Pencil, Trash2, TriangleAlert, Upload, X } from 'lucide-react';
import clsx from 'clsx';
import { useLazyQuery, useMutation, useQuery } from '@apollo/client/react';
import { Container } from '@/components/container';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import { useAuthContext } from '@/auth/useAuthContext';
import { getPermissionsFromToken } from '@/utils/permissions';
import { toast } from 'sonner';
import { useDemo8Layout } from '@/layouts/demo8';
import { URL_2 } from '@/config/urls';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet';
import {
  CLOSE_PROGRAM,
  CREATE_PROGRAM,
  DELETE_PROGRAM,
  GET_PROGRAM_MANAGERS,
  GET_PROGRAMS,
  PROGRAM_CLOSURE_CHECK,
  ProgramBudgetLine,
  ProgramClosureCheck,
  ProgramManager,
  ProgramRecord,
  ProgramBudgetUploadChange,
  ProgramBudgetUploadResult,
  SAVE_PROGRAM_STRUCTURE,
  START_BUDGET_REVISION,
  UPLOAD_PROGRAM_BUDGET
} from '@/gql/programs';

const formatMoney = (value: number) =>
  new Intl.NumberFormat('en-UG', {
    style: 'currency',
    currency: 'UGX',
    maximumFractionDigits: 0
  }).format(value || 0);

const BUDGET_CHANGE_LEVEL_LABEL: Record<ProgramBudgetUploadChange['level'], string> = {
  outcome: 'Outcome',
  output: 'Output',
  activity: 'Activity',
  budgetLine: 'Budget line'
};

const formatQuantity = (value?: number | null) =>
  new Intl.NumberFormat('en-UG', { maximumFractionDigits: 2 }).format(Number(value || 0));

// One row per budget line in the upload preview. For updated lines, any
// field whose value changes is shown as "old → new".
const BudgetLinePreviewRow = ({ change }: { change: ProgramBudgetUploadChange }) => {
  const isUpdate = change.action === 'updated';
  const field = (
    label: string,
    current: string,
    previous: string | null,
  ) => {
    const changed = isUpdate && previous !== null && previous !== current;
    return (
      <div className="min-w-0">
        <p className="text-[10px] uppercase tracking-wide text-slate-400">{label}</p>
        {changed ? (
          <p className="text-xs">
            <span className="text-slate-400 line-through">{previous}</span>{' '}
            <span className="font-semibold text-amber-700">→ {current}</span>
          </p>
        ) : (
          <p className="text-xs text-slate-700">{current}</p>
        )}
      </div>
    );
  };

  return (
    <li className="rounded-lg border border-slate-200 bg-white p-3">
      <p className="text-sm font-medium text-slate-900">{change.name}</p>
      {change.path && <p className="text-[11px] text-slate-500">{change.path}</p>}
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {field('Units', change.units || '', isUpdate ? change.previousUnits ?? '' : null)}
        {field('Unit cost', formatMoney(Number(change.unitPrice)), isUpdate ? formatMoney(Number(change.previousUnitPrice)) : null)}
        {field('Quantity', formatQuantity(change.quantity), isUpdate ? formatQuantity(change.previousQuantity) : null)}
        {field('Frequency', formatQuantity(change.frequency), isUpdate ? formatQuantity(change.previousFrequency) : null)}
        {field('Total', formatMoney(Number(change.totalAmount)), isUpdate ? formatMoney(Number(change.previousTotalAmount)) : null)}
      </div>
    </li>
  );
};

const makeId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
const cloneProgram = (program: ProgramRecord): ProgramRecord => structuredClone(program);

type ProgramStatusFilter = 'active' | 'closed' | 'all';
const PROGRAM_STATUS_FILTERS: { value: ProgramStatusFilter; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' }
];
const isProgramClosed = (program?: { status?: string | null } | null) => program?.status === 'closed';
// "Dec 2026" for list labels, "2 Dec 2026" for the closed banner.
const formatClosedDate = (value?: string | null, withDay = false) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', withDay
    ? { day: 'numeric', month: 'short', year: 'numeric' }
    : { month: 'short', year: 'numeric' });
};

const REVISION_LABELS = ['Original', 'Revision I', 'Revision II'];
const MAX_REVISION = REVISION_LABELS.length - 1;
const revisionLabel = (revision: number) => REVISION_LABELS[revision] || `Revision ${revision}`;

// A budget line's figures in earlier review stages, next to its current figures.
const BudgetLineHistory = ({ line, currentRevision }: { line: ProgramBudgetLine; currentRevision: number }) => {
  const [open, setOpen] = useState(false);
  const history = [...(line.revisions || [])].sort((a, b) => a.revision - b.revision);

  if (currentRevision === 0) return null;
  if (!history.length) {
    return (
      <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
        New in {revisionLabel(currentRevision)}
      </p>
    );
  }

  const previous = history[history.length - 1];
  const change = Number(line.totalAmount || 0) - Number(previous.totalAmount || 0);

  return (
    <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2">
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left text-[11px] text-slate-500"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <History size={12} className="shrink-0 text-slate-400" />
        {history.map((entry) => (
          <span key={entry.revision}>
            {entry.label}: <strong className="font-semibold text-slate-600">{formatMoney(entry.totalAmount)}</strong>
          </span>
        ))}
        <span>
          {revisionLabel(currentRevision)} (current):{' '}
          <strong className="font-semibold text-[#172550]">{formatMoney(line.totalAmount)}</strong>
        </span>
        {Math.abs(change) >= 1 && (
          <span className={clsx('font-semibold', change > 0 ? 'text-amber-700' : 'text-emerald-700')}>
            {change > 0 ? '+' : '−'}
            {formatMoney(Math.abs(change))} vs {previous.label}
          </span>
        )}
        <ChevronRight size={12} className={clsx('ml-auto shrink-0 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <table className="mt-2 w-full text-[11px]">
          <thead>
            <tr className="text-left text-slate-400">
              <th className="py-1 pr-2 font-semibold">Stage</th>
              <th className="py-1 pr-2 font-semibold">Unit cost</th>
              <th className="py-1 pr-2 font-semibold">Qty</th>
              <th className="py-1 pr-2 font-semibold">Freq</th>
              <th className="py-1 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody className="text-slate-600">
            {history.map((entry) => (
              <tr key={entry.revision} className="border-t border-slate-100">
                <td className="py-1 pr-2">{entry.label}</td>
                {entry.hasBreakdown ? (
                  <>
                    <td className="py-1 pr-2">{formatMoney(Number(entry.unitPrice || 0))}</td>
                    <td className="py-1 pr-2">{entry.quantity}</td>
                    <td className="py-1 pr-2">{entry.frequency}</td>
                  </>
                ) : (
                  <td className="py-1 pr-2 italic text-slate-400" colSpan={3}>Total only (from budget workbook)</td>
                )}
                <td className="py-1 text-right font-semibold">{formatMoney(entry.totalAmount)}</td>
              </tr>
            ))}
            <tr className="border-t border-slate-200 font-semibold text-[#172550]">
              <td className="py-1 pr-2">{revisionLabel(currentRevision)} (current)</td>
              <td className="py-1 pr-2">{formatMoney(line.unitPrice)}</td>
              <td className="py-1 pr-2">{line.quantity}</td>
              <td className="py-1 pr-2">{line.frequency}</td>
              <td className="py-1 text-right">{formatMoney(line.totalAmount)}</td>
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
};

type BudgetLineDraft = {
  outcomeId: string;
  outputId: string;
  activityId: string;
  budgetLineId: string | null;
  name: string;
  quantity: string;
  frequency: string;
  unitPrice: string;
  units: string;
};

type PlanNodeEditor = {
  mode: 'create' | 'edit';
  kind: 'outcome' | 'output' | 'activity';
  name: string;
  outcomeId?: string;
  outputId?: string;
  activityId?: string;
};

const calculateBudgetLineTotal = (draft: Pick<BudgetLineDraft, 'quantity' | 'frequency' | 'unitPrice'>) => {
  const quantity = Number(draft.quantity || 0);
  const frequency = Number(draft.frequency || 0);
  const unitPrice = Number(draft.unitPrice || 0);
  return quantity * frequency * unitPrice ;
};

// Row-action kebab menu used at every hierarchy level below "Outcome".
// Keeping this as one shared component keeps the Edit/Remove affordance
// visually identical across Output / Activity / Budget Line rows.
const RowActionsMenu = ({
  onEdit,
  onRemove,
  editLabel = 'Edit',
  removeLabel = 'Remove'
}: {
  onEdit?: () => void;
  onRemove: () => void;
  editLabel?: string;
  removeLabel?: string;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button
        type="button"
        className="btn btn-icon btn-sm btn-light shrink-0"
        aria-label="Row actions"
      >
        <MoreVertical size={16} />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-36">
      {onEdit && (
        <DropdownMenuItem onClick={onEdit} className="gap-2 text-slate-700">
          <Pencil size={14} /> {editLabel}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={onRemove} className="gap-2 text-rose-600 focus:text-rose-600">
        <Trash2 size={14} /> {removeLabel}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);

export const ProjectsPage = () => {
  const { auth } = useAuthContext();
  const { setPageActions } = useDemo8Layout();
  const permissions = useMemo(() => getPermissionsFromToken(auth?.access_token), [auth?.access_token]);
  const canManagePrograms = Boolean(
    permissions.can_manage_programs ||
      permissions.can_create_programs ||
      permissions.can_edit_programs ||
      permissions.can_manage_users ||
      permissions.can_manage_roles
  );

  const canStartRevision = Boolean(permissions.can_manage_programs || permissions.can_enter_budget);
  const canCloseProgram = Boolean(permissions.can_close_program);

  const { loading, error, data, refetch } = useQuery<{ programs: ProgramRecord[] }>(GET_PROGRAMS, {
    fetchPolicy: 'network-only'
  });
  const { data: managerData } = useQuery<{ programManagers: ProgramManager[] }>(GET_PROGRAM_MANAGERS, {
    fetchPolicy: 'network-only'
  });

  const [createProgram] = useMutation<{
    createProgram: { success: boolean; message?: string; program?: ProgramRecord | null };
  }, { input: Record<string, unknown> }>(CREATE_PROGRAM, {
    refetchQueries: [{ query: GET_PROGRAMS }, { query: GET_PROGRAM_MANAGERS }],
    awaitRefetchQueries: true
  });
  const [saveProgramStructure] = useMutation<{
    saveProgramStructure: { success: boolean; message?: string };
  }, { input: Record<string, unknown> }>(SAVE_PROGRAM_STRUCTURE, {
    refetchQueries: [{ query: GET_PROGRAMS }],
    awaitRefetchQueries: true
  });
  const [deleteProgram] = useMutation<{
    deleteProgram: { success: boolean; message?: string };
  }, { id: string }>(DELETE_PROGRAM, {
    refetchQueries: [{ query: GET_PROGRAMS }],
    awaitRefetchQueries: true
  });
  const [uploadProgramBudget, { loading: uploadingBudget }] = useMutation<
    { uploadProgramBudget: ProgramBudgetUploadResult },
    { programId: string; file: File; dryRun?: boolean }
  >(UPLOAD_PROGRAM_BUDGET);

  const [startBudgetRevision, { loading: startingRevision }] = useMutation<
    { startBudgetRevision: { success: boolean; message: string } },
    { programId: string; budgetAmount: number; note?: string | null }
  >(START_BUDGET_REVISION, {
    refetchQueries: [{ query: GET_PROGRAMS }],
    awaitRefetchQueries: true
  });

  const [runClosureCheck, { data: closureData, loading: checkingClosure, error: closureCheckError }] = useLazyQuery<
    { programClosureCheck: ProgramClosureCheck },
    { programId: string }
  >(PROGRAM_CLOSURE_CHECK, { fetchPolicy: 'network-only' });
  const [closeProgram, { loading: closingProgram }] = useMutation<
    { closeProgram: { success: boolean; message: string } },
    { programId: string; note?: string | null }
  >(CLOSE_PROGRAM, {
    refetchQueries: [{ query: GET_PROGRAMS }],
    awaitRefetchQueries: true
  });
  const [closeSheetOpen, setCloseSheetOpen] = useState(false);
  const [closeNote, setCloseNote] = useState('');

  const allPrograms = data?.programs || [];
  const managers = managerData?.programManagers || [];
  const [statusFilter, setStatusFilter] = useState<ProgramStatusFilter>('active');
  const programCounts = useMemo(() => ({
    active: allPrograms.filter((program) => !isProgramClosed(program)).length,
    closed: allPrograms.filter((program) => isProgramClosed(program)).length,
    all: allPrograms.length
  }), [allPrograms]);
  // The list (and the default selection) only shows programs matching the filter.
  const programs = useMemo(
    () => allPrograms.filter((program) =>
      statusFilter === 'all' ? true : statusFilter === 'closed' ? isProgramClosed(program) : !isProgramClosed(program)
    ),
    [allPrograms, statusFilter]
  );
  const [revisionDialogOpen, setRevisionDialogOpen] = useState(false);
  const [revisionNote, setRevisionNote] = useState('');
  const [revisionBudget, setRevisionBudget] = useState('');

  const [selectedProgramId, setSelectedProgramId] = useState('');
  const [draftProgram, setDraftProgram] = useState<ProgramRecord | null>(null);
  const [structureDirty, setStructureDirty] = useState(false);
  const [savingStructure, setSavingStructure] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [creatingProgram, setCreatingProgram] = useState(false);
  const [createError, setCreateError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [programName, setProgramName] = useState('');
  const [programDescription, setProgramDescription] = useState('');
  const [budgetAmount, setBudgetAmount] = useState('');
  const [programManagerId, setProgramManagerId] = useState('');
  const [programType, setProgramType] = useState<'Activity' | 'Admin'>('Activity');
  const [editingProgramId, setEditingProgramId] = useState<string | null>(null);
  const [deletingProgramId, setDeletingProgramId] = useState<string | null>(null);
  const [budgetSheetOpen, setBudgetSheetOpen] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState<BudgetLineDraft | null>(null);
  const [selectedOutcomeId, setSelectedOutcomeId] = useState<string | null>(null);
  const [selectedOutputId, setSelectedOutputId] = useState<string | null>(null);
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
  const [nodeEditor, setNodeEditor] = useState<PlanNodeEditor | null>(null);
  const budgetFileInputRef = useRef<HTMLInputElement>(null);
  const [budgetUploadSheetOpen, setBudgetUploadSheetOpen] = useState(false);
  const [budgetUploadErrors, setBudgetUploadErrors] = useState<string[]>([]);
  const [budgetUploadFile, setBudgetUploadFile] = useState<File | null>(null);
  const [budgetPreview, setBudgetPreview] = useState<ProgramBudgetUploadResult | null>(null);
  const [showUnchangedLines, setShowUnchangedLines] = useState(false);
  const [savingBudgetUpload, setSavingBudgetUpload] = useState(false);

  // Inline "Add a brief program description..." affordance (Program header).
  // NOTE: SAVE_PROGRAM_STRUCTURE currently only persists the outcomes tree.
  // This updates the local draft (and flags structureDirty) so it rides
  // along with the next structure save; if description needs its own
  // mutation/field on the backend, swap the onSave handler below to call it.
  const [editingDescription, setEditingDescription] = useState(false);
  const [descriptionDraft, setDescriptionDraft] = useState('');

  const activityTotal = (activity: ProgramRecord['outcomes'][number]['outputs'][number]['activities'][number]) =>
    activity.budgetLines.reduce((sum, line) => sum + Number(line.totalAmount || 0), 0);
  const outputTotal = (output: ProgramRecord['outcomes'][number]['outputs'][number]) =>
    output.activities.reduce((sum, activity) => sum + activityTotal(activity), 0);
  const outcomeTotal = (outcome: ProgramRecord['outcomes'][number]) =>
    outcome.outputs.reduce((sum, output) => sum + outputTotal(output), 0);

  useEffect(() => {
    if (!programs.length) {
      setSelectedProgramId('');
      setDraftProgram(null);
      return;
    }

    if (!selectedProgramId || !programs.some((program) => program.id === selectedProgramId)) {
      setSelectedProgramId(programs[0].id);
    }
  }, [programs, selectedProgramId]);

  useEffect(() => {
    const selected = programs.find((program) => program.id === selectedProgramId) || null;
    setDraftProgram(selected ? cloneProgram(selected) : null);
    setStructureDirty(false);
    setEditingDescription(false);
    setDescriptionDraft(selected?.description || '');
    setSelectedOutcomeId(null);
    setSelectedOutputId(null);
    setSelectedActivityId(null);
  }, [programs, selectedProgramId]);

  const selectedProgram = draftProgram;
  // A closed program is read-only: hide every edit control for it.
  const selectedClosed = isProgramClosed(selectedProgram);
  const canEditSelected = canManagePrograms && !selectedClosed;
  // Budget review stage. Budget lines always hold the current stage's figures,
  // so every total below (including unsaved edits) is the latest review.
  const currentRevision = Number(selectedProgram?.currentRevision || 0);
  const currentBudgetTotal = (selectedProgram?.outcomes || []).reduce((sum, outcome) => sum + outcomeTotal(outcome), 0);
  const hasBudgetLines = (selectedProgram?.outcomes || []).some((outcome) =>
    outcome.outputs.some((output) => output.activities.some((activity) => activity.budgetLines.length > 0))
  );
  // Program budget at the latest review (reviewed together with the lines), falling
  // back to the budget lines' total when no program budget was set.
  const programBudget = Number(selectedProgram?.budgetAmount || 0) > 0
    ? Number(selectedProgram?.budgetAmount || 0)
    : currentBudgetTotal;
  // Remaining = program budget - what has been accounted for in accountabilities.
  const remainingBudget = programBudget - Number(selectedProgram?.accountedTotal || 0);

  // Closure check results only count for the program they were run for.
  const closureCheck =
    closureData?.programClosureCheck && closureData.programClosureCheck.programId === selectedProgram?.id
      ? closureData.programClosureCheck
      : null;

  const handleOpenCloseSheet = () => {
    if (!selectedProgram) return;
    if (structureDirty) {
      toast.error('Save your changes before closing the program.');
      return;
    }
    setCloseNote('');
    setCloseSheetOpen(true);
    void runClosureCheck({ variables: { programId: selectedProgram.id } });
  };

  const handleConfirmCloseProgram = async () => {
    if (!selectedProgram || !closureCheck?.canClose) return;
    try {
      const result = await closeProgram({
        variables: { programId: selectedProgram.id, note: closeNote.trim() || null }
      });
      toast.success(result.data?.closeProgram.message || 'Program closed.');
      setCloseSheetOpen(false);
      // The program now belongs under "Closed"; keep it selected and visible.
      setStatusFilter((current) => (current === 'active' ? 'closed' : current));
    } catch (closeError) {
      toast.error(closeError instanceof Error ? closeError.message : 'Failed to close the program.');
      // Something changed since the check (e.g. a new requisition) - show the latest state.
      void runClosureCheck({ variables: { programId: selectedProgram.id } });
    }
  };

  const handleStartRevision = async () => {
    if (!selectedProgram) return;
    if (structureDirty) {
      toast.error('Save your changes first, so they are kept as the current stage.');
      return;
    }
    const newBudget = Number(revisionBudget.replace(/,/g, ''));
    if (revisionBudget.trim() === '' || !Number.isFinite(newBudget) || newBudget < 0) {
      toast.error(`Enter the ${revisionLabel(currentRevision + 1)} program budget.`);
      return;
    }
    try {
      const result = await startBudgetRevision({
        variables: { programId: selectedProgram.id, budgetAmount: newBudget, note: revisionNote.trim() || null }
      });
      toast.success(result.data?.startBudgetRevision.message || 'Budget review started.');
      setRevisionDialogOpen(false);
    } catch (startError) {
      toast.error(startError instanceof Error ? startError.message : 'Failed to start the budget review.');
    }
  };
  // Admin-type programs store their activities under one hidden outcome/output
  // pair created by the server at program creation time; the UI never shows
  // that pair, it just reads/writes through it.
  const adminOutcome = selectedProgram?.type === 'Admin' ? selectedProgram.outcomes[0] : undefined;
  const adminOutput = adminOutcome?.outputs[0];
  const selectedOutcome = selectedProgram?.outcomes.find((item) => item.id === selectedOutcomeId);
  const selectedOutput = selectedOutcome?.outputs.find((item) => item.id === selectedOutputId);
  const selectedActivity = (selectedProgram?.type === 'Admin'
    ? adminOutput?.activities
    : selectedOutput?.activities
  )?.find((item) => item.id === selectedActivityId);

  const updateDraft = (updater: (program: ProgramRecord) => ProgramRecord) => {
    setDraftProgram((current) => {
      if (!current) return current;
      return updater(cloneProgram(current));
    });
    setStructureDirty(true);
  };

  const addOutcome = (name: string) => {
    if (!selectedProgram) return;
    updateDraft((program) => {
      program.outcomes.push({
        id: makeId('outcome'),
        name,
        sortOrder: program.outcomes.length,
        outputs: []
      });
      return program;
    });
  };

  const addOutput = (outcomeId: string, name: string) => {
    updateDraft((program) => {
      const outcome = program.outcomes.find((item) => item.id === outcomeId);
      if (!outcome) return program;
      outcome.outputs.push({
        id: makeId('output'),
        name,
        sortOrder: outcome.outputs.length,
        activities: []
      });
      return program;
    });
  };

  const addActivity = (outcomeId: string, outputId: string, name: string) => {
    updateDraft((program) => {
      const activityParent = program.outcomes.find((item) => item.id === outcomeId)?.outputs.find((item) => item.id === outputId);
      if (!activityParent) return program;
      activityParent.activities.push({
        id: makeId('activity'),
        name,
        sortOrder: activityParent.activities.length,
        budgetLines: []
      });
      return program;
    });
  };

  const addBudgetLine = (outcomeId: string, outputId: string, activityId: string) => {
    setBudgetDraft({
      outcomeId,
      outputId,
      activityId,
      budgetLineId: null,
      name: ``,
      quantity: '1',
      frequency: '1',
      unitPrice: '0',
      units: ''
    });
    setBudgetSheetOpen(true);
  };

  const renameOutcome = (outcomeId: string, name: string) => {
    updateDraft((program) => {
      const outcome = program.outcomes.find((item) => item.id === outcomeId);
      if (outcome) outcome.name = name;
      return program;
    });
  };

  const renameOutput = (outcomeId: string, outputId: string, name: string) => {
    updateDraft((program) => {
      const output = program.outcomes.find((item) => item.id === outcomeId)?.outputs.find((item) => item.id === outputId);
      if (output) output.name = name;
      return program;
    });
  };

  const renameActivity = (outcomeId: string, outputId: string, activityId: string, name: string) => {
    updateDraft((program) => {
      const activity = program.outcomes
        .find((item) => item.id === outcomeId)
        ?.outputs.find((item) => item.id === outputId)
        ?.activities.find((item) => item.id === activityId);
      if (activity) activity.name = name;
      return program;
    });
  };

  const handleSaveNodeName = () => {
    const name = nodeEditor?.name.trim();
    if (!nodeEditor || !name) return;

    if (nodeEditor.mode === 'create') {
      if (nodeEditor.kind === 'outcome') {
        addOutcome(name);
      } else if (nodeEditor.kind === 'output' && nodeEditor.outcomeId) {
        addOutput(nodeEditor.outcomeId, name);
      } else if (
        nodeEditor.kind === 'activity' &&
        nodeEditor.outcomeId &&
        nodeEditor.outputId
      ) {
        addActivity(nodeEditor.outcomeId, nodeEditor.outputId, name);
      }

      setNodeEditor(null);
      return;
    }

    if (nodeEditor.kind === 'outcome' && nodeEditor.outcomeId) {
      renameOutcome(nodeEditor.outcomeId, name);
    } else if (
      nodeEditor.kind === 'output' &&
      nodeEditor.outcomeId &&
      nodeEditor.outputId
    ) {
      renameOutput(nodeEditor.outcomeId, nodeEditor.outputId, name);
    } else if (
      nodeEditor.kind === 'activity' &&
      nodeEditor.outcomeId &&
      nodeEditor.outputId &&
      nodeEditor.activityId
    ) {
      renameActivity(
        nodeEditor.outcomeId,
        nodeEditor.outputId,
        nodeEditor.activityId,
        name
      );
    }

    setNodeEditor(null);
  };

  const openBudgetLineSheet = (outcomeId: string, outputId: string, activityId: string, budgetLineId?: string) => {
    const existingBudgetLine = budgetLineId
      ? selectedProgram?.outcomes
          .find((item) => item.id === outcomeId)
          ?.outputs.find((item) => item.id === outputId)
          ?.activities.find((item) => item.id === activityId)
          ?.budgetLines.find((item) => item.id === budgetLineId)
      : null;

    setBudgetDraft({
      outcomeId,
      outputId,
      activityId,
      budgetLineId: existingBudgetLine?.id || null,
      name: existingBudgetLine?.name || 'Budget Line',
      quantity: String(existingBudgetLine?.quantity ?? 1),
      frequency: String(existingBudgetLine?.frequency ?? 1),
      unitPrice: String(existingBudgetLine?.unitPrice ?? 0),
      units: String(existingBudgetLine?.units ?? '')
    });
    setBudgetSheetOpen(true);
  };

  const handleSaveBudgetLine = () => {
    if (!budgetDraft) return;

    updateDraft((program) => {
      const outcome = program.outcomes.find((item) => item.id === budgetDraft.outcomeId);
      const output = outcome?.outputs.find((item) => item.id === budgetDraft.outputId);
      const activity = output?.activities.find((item) => item.id === budgetDraft.activityId);
      if (!activity) return program;

      const totalAmount = calculateBudgetLineTotal(budgetDraft);
      const existingBudgetLine = budgetDraft.budgetLineId
        ? activity.budgetLines.find((item) => item.id === budgetDraft.budgetLineId)
        : null;

      if (existingBudgetLine) {
        existingBudgetLine.name = budgetDraft.name.trim() || 'Budget Line';
        existingBudgetLine.quantity = Number(budgetDraft.quantity || 0);
        existingBudgetLine.frequency = Number(budgetDraft.frequency || 0);
        existingBudgetLine.unitPrice = Number(budgetDraft.unitPrice || 0);
        existingBudgetLine.units = budgetDraft.units || '';
        existingBudgetLine.totalAmount = totalAmount;
        existingBudgetLine.sortOrder = existingBudgetLine.sortOrder;
      } else {
        activity.budgetLines.push({
          id: makeId('line'),
          name: budgetDraft.name.trim() || 'Budget Line',
          quantity: Number(budgetDraft.quantity || 0),
          frequency: Number(budgetDraft.frequency || 0),
          unitPrice: Number(budgetDraft.unitPrice || 0),
          units: budgetDraft.units || '',
          totalAmount,
          sortOrder: activity.budgetLines.length
        });
      }

      return program;
    });

    setBudgetSheetOpen(false);
    setBudgetDraft(null);
  };

  const removeOutcome = (outcomeId: string) => {
    updateDraft((program) => {
      program.outcomes = program.outcomes.filter((item) => item.id !== outcomeId);
      return program;
    });
  };

  const removeOutput = (outcomeId: string, outputId: string) => {
    updateDraft((program) => {
      const outcome = program.outcomes.find((item) => item.id === outcomeId);
      if (!outcome) return program;
      outcome.outputs = outcome.outputs.filter((item) => item.id !== outputId);
      return program;
    });
  };

  const removeActivity = (outcomeId: string, outputId: string, activityId: string) => {
    updateDraft((program) => {
      const output = program.outcomes.find((item) => item.id === outcomeId)?.outputs.find((item) => item.id === outputId);
      if (!output) return program;
      output.activities = output.activities.filter((item) => item.id !== activityId);
      return program;
    });
  };

  const removeBudgetLine = (outcomeId: string, outputId: string, activityId: string, budgetLineId: string) => {
    updateDraft((program) => {
      const activity = program.outcomes
        .find((item) => item.id === outcomeId)
        ?.outputs.find((item) => item.id === outputId)
        ?.activities.find((item) => item.id === activityId);
      if (!activity) return program;
      activity.budgetLines = activity.budgetLines.filter((item) => item.id !== budgetLineId);
      return program;
    });
  };

  const handleOpenCreateProgram = useCallback(() => {
    setEditingProgramId(null);
    setProgramName('');
    setProgramDescription('');
    setBudgetAmount('');
    setProgramManagerId('');
    setProgramType('Activity');
    setCreateError('');
    setCreateOpen(true);
  }, []);

  useEffect(() => {
    if (!canManagePrograms) {
      setPageActions([]);
      return;
    }

    setPageActions([{ label: 'New Program', onClick: handleOpenCreateProgram, icon: 'plus' }]);
    return () => setPageActions([]);
  }, [canManagePrograms, handleOpenCreateProgram, setPageActions]);

  const handleOpenEditProgram = (program: ProgramRecord) => {
    setEditingProgramId(program.id);
    setProgramName(program.name);
    setProgramDescription(program.description || '');
    setBudgetAmount(String(program.budgetAmount ?? ''));
    setProgramManagerId(program.programManagerId || '');
    setProgramType(program.type || 'Activity');
    setCreateError('');
    setCreateOpen(true);
  };

  const handleDeleteProgram = async (program: ProgramRecord) => {
    if (!window.confirm(`Delete program "${program.name}"? This cannot be undone.`)) return;

    setDeletingProgramId(program.id);
    try {
      const response = await deleteProgram({ variables: { id: program.id } });
      if (!response.data?.deleteProgram?.success) {
        throw new Error(response.data?.deleteProgram?.message || 'Failed to delete program.');
      }
      toast.success('Program deleted successfully.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to delete program.');
    } finally {
      setDeletingProgramId(null);
    }
  };

  const handleCreateProgram = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreateError('');

    if (!programName.trim()) {
      setCreateError('Program name is required.');
      return;
    }
    
    setCreatingProgram(true);
    try {
      const response = await createProgram({
        variables: {
          input: {
            id: editingProgramId || null,
            name: programName.trim(),
            description: programDescription.trim() || null,
            budgetAmount: Number(budgetAmount || 0),
            programManagerId: programManagerId || null,
            status: 'active',
            type: editingProgramId ? undefined : programType
          }
        }
      });

      // console.log('createProgram response:', response);

      const savedProgram = response.data?.createProgram?.program;
      const wasEdit = Boolean(editingProgramId);
      await refetch();
      setCreateOpen(false);
      setEditingProgramId(null);
      setProgramName('');
      setProgramDescription('');
      setBudgetAmount('');
      setProgramManagerId('');
      setProgramType('Activity');

      if (savedProgram?.id) {
        setSelectedProgramId(savedProgram.id);
      }

      toast.success(wasEdit ? 'Program updated successfully.' : 'Program created successfully.');
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Failed to save program.');
    } finally {
      setCreatingProgram(false);
    }
  };

  const handleSaveStructure = async () => {
    if (!selectedProgram) return;

    setSavingStructure(true);
    setSaveError('');

    try {
      const response = await saveProgramStructure({
        variables: {
          input: {
            programId: selectedProgram.id,
            outcomes: selectedProgram.outcomes.map((outcome, outcomeIndex) => ({
              id: outcome.id.startsWith('outcome-') ? null : outcome.id,
              name: outcome.name,
              sortOrder: outcomeIndex,
              outputs: outcome.outputs.map((output, outputIndex) => ({
                id: output.id.startsWith('output-') ? null : output.id,
                name: output.name,
                sortOrder: outputIndex,
                activities: output.activities.map((activity, activityIndex) => ({
                  id: activity.id.startsWith('activity-') ? null : activity.id,
                  name: activity.name,
                  sortOrder: activityIndex,
                  budgetLines: activity.budgetLines.map((budgetLine, budgetLineIndex) => ({
                    id: budgetLine.id.startsWith('line-') ? null : budgetLine.id,
                    name: budgetLine.name,
                    quantity: budgetLine.quantity,
                    frequency: budgetLine.frequency,
                    unitPrice: budgetLine.unitPrice,
                    units: budgetLine.units,
                    totalAmount: budgetLine.totalAmount,
                    sortOrder: budgetLineIndex
                  }))
                }))
              }))
            }))
          }
        }
      });

      if (!response.data?.saveProgramStructure?.success) {
        throw new Error(response.data?.saveProgramStructure?.message || 'Failed to save program structure.');
      }

      await refetch();
      setStructureDirty(false);
      toast.success('Program structure saved successfully.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message: 'Failed to save program structure.' );
      // setSaveError(error instanceof Error ? error.message : 'Failed to save program structure.');
    } finally {
      setSavingStructure(false);
    }
  };

  const handleSaveDescription = () => {
    updateDraft((program) => {
      program.description = descriptionDraft.trim();
      return program;
    });
    setEditingDescription(false);
  };

  const handleUploadBudgetClick = () => {
    if (!selectedProgram) return;
    budgetFileInputRef.current?.click();
  };

  const handleBudgetFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] || null;
    event.target.value = '';
    if (!file || !selectedProgram) return;

    // Dry run: the server works out exactly what would change and rolls it
    // back, so the user can review it before anything is saved.
    setBudgetUploadErrors([]);
    setBudgetPreview(null);
    setBudgetUploadFile(null);
    setShowUnchangedLines(false);
    try {
      const response = await uploadProgramBudget({
        variables: { programId: selectedProgram.id, file, dryRun: true }
      });
      const result = response.data?.uploadProgramBudget;

      if (result?.success) {
        setBudgetUploadFile(file);
        setBudgetPreview(result);
      } else if (result?.errors?.length) {
        setBudgetUploadErrors(result.errors);
        toast.error('The file has errors. Review the details and try again.');
      } else {
        toast.error(result?.message || 'Unable to read this budget. Please try again.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to read this budget. Please try again.');
    }
  };

  const resetBudgetUpload = () => {
    setBudgetUploadErrors([]);
    setBudgetPreview(null);
    setBudgetUploadFile(null);
    setShowUnchangedLines(false);
  };

  const handleBudgetUploadSheetChange = (open: boolean) => {
    setBudgetUploadSheetOpen(open);
    if (!open) resetBudgetUpload();
  };

  const handleSaveBudgetUpload = async () => {
    if (!budgetUploadFile || !selectedProgram) return;
    setSavingBudgetUpload(true);
    try {
      const response = await uploadProgramBudget({
        variables: { programId: selectedProgram.id, file: budgetUploadFile, dryRun: false },
        refetchQueries: [{ query: GET_PROGRAMS }],
        awaitRefetchQueries: true
      });
      const result = response.data?.uploadProgramBudget;

      if (result?.success) {
        toast.success(result.message);
        handleBudgetUploadSheetChange(false);
      } else if (result?.errors?.length) {
        setBudgetPreview(null);
        setBudgetUploadErrors(result.errors);
        toast.error('The file has errors. Review the details and try again.');
      } else {
        toast.error(result?.message || 'Unable to save this budget. Please try again.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to save this budget. Please try again.');
    } finally {
      setSavingBudgetUpload(false);
    }
  };

  const budgetPreviewGroups = useMemo(() => {
    const changes = budgetPreview?.changes || [];
    return {
      newStructure: changes.filter((change) => change.level !== 'budgetLine'),
      newLines: changes.filter((change) => change.level === 'budgetLine' && change.action === 'new'),
      updatedLines: changes.filter((change) => change.level === 'budgetLine' && change.action === 'updated'),
      unchangedLines: changes.filter((change) => change.level === 'budgetLine' && change.action === 'unchanged')
    };
  }, [budgetPreview]);

  const budgetPreviewHasChanges =
    budgetPreviewGroups.newStructure.length + budgetPreviewGroups.newLines.length + budgetPreviewGroups.updatedLines.length > 0;

  return (
    <Container>
      <div className="py-4 sm:py-5 lg:py-6">
        {loading ? (
          <div className="grid lg:grid-cols-3 gap-4">
            <div className="card p-4 lg:col-span-1 space-y-3">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
            <div className="card p-4 lg:col-span-2 space-y-4">
              <Skeleton className="h-6 w-72" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          </div>
        ) : error ? (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            Failed to load programs.
          </div>
        ) : (
          <div className="grid lg:grid-cols-3 gap-4">
            <aside className="card p-4 lg:col-span-1 space-y-2">
              <div className="flex min-h-8 items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Programs</h3>
              </div>

              <div
                role="radiogroup"
                aria-label="Filter programs by status"
                className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1"
              >
                {PROGRAM_STATUS_FILTERS.map((filter) => (
                  <button
                    key={filter.value}
                    type="button"
                    role="radio"
                    aria-checked={statusFilter === filter.value}
                    onClick={() => setStatusFilter(filter.value)}
                    className={clsx(
                      'rounded-md px-2 py-1.5 text-xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#2aaed3]',
                      statusFilter === filter.value
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-500 hover:text-slate-700'
                    )}
                  >
                    {filter.label}
                    <span className="ml-1 font-normal text-slate-400">{programCounts[filter.value]}</span>
                  </button>
                ))}
              </div>

              {programs.length === 0 ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-600">
                  <p>
                    {allPrograms.length === 0
                      ? 'No programs have been created yet.'
                      : statusFilter === 'closed'
                        ? 'No programs have been closed yet.'
                        : 'No active programs.'}
                  </p>
                </div>
              ) : (
                programs.map((program) => (
                  <div
                    key={program.id}
                    onClick={() => setSelectedProgramId(program.id)}
                    className={`w-full rounded-lg border px-3 py-2 text-left cursor-pointer flex items-start justify-between gap-2 ${selectedProgram?.id === program.id ? 'border-blue-200 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">{program.name}</p>
                      <p className="text-xs text-slate-500 mt-1">
                        {formatMoney(program.budgetAmount)} · {program.programManagerName || 'Unassigned'}
                      </p>
                      {isProgramClosed(program) && (
                        <p className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                          <Lock size={10} />
                          Closed{program.closedAt ? ` ${formatClosedDate(program.closedAt)}` : ''}
                        </p>
                      )}
                    </div>
                    {canManagePrograms && !isProgramClosed(program) && (
                      <div onClick={(event) => event.stopPropagation()} className="shrink-0">
                        <RowActionsMenu
                          editLabel="Edit"
                          removeLabel={deletingProgramId === program.id ? 'Deleting...' : 'Delete'}
                          onEdit={() => handleOpenEditProgram(program)}
                          onRemove={() => handleDeleteProgram(program)}
                        />
                      </div>
                    )}
                  </div>
                ))
              )}
            </aside>

            <section className="card overflow-hidden lg:col-span-2">
              {!selectedProgram ? (
                <div className="p-6">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-600">
                    Select a program to view its plan.
                  </div>
                </div>
              ) : (
                <>
                  <div className="border-b border-slate-200 p-5 sm:p-6">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-xl font-bold tracking-[-0.02em] text-[#172550]">
                            {selectedProgram.name}
                          </h2>
                          <span className="rounded-full bg-[#e9f8fc] px-2.5 py-1 text-[11px] font-bold text-[#227f9e]">
                            {selectedProgram.type === 'Admin' ? 'Administrative program' : 'Standard program'}
                          </span>
                          <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold capitalize text-emerald-700">
                            {selectedProgram.status}
                          </span>
                        </div>

                        {editingDescription ? (
                          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                            <input
                              autoFocus
                              className="input flex-1"
                              value={descriptionDraft}
                              placeholder="Add a short description"
                              onChange={(event) => setDescriptionDraft(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') handleSaveDescription();
                                if (event.key === 'Escape') {
                                  setDescriptionDraft(selectedProgram.description || '');
                                  setEditingDescription(false);
                                }
                              }}
                            />
                            <div className="flex gap-2">
                              <button type="button" className="btn btn-sm btn-primary" onClick={handleSaveDescription}>Save</button>
                              <button
                                type="button"
                                className="btn btn-sm btn-light"
                                onClick={() => {
                                  setDescriptionDraft(selectedProgram.description || '');
                                  setEditingDescription(false);
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : selectedClosed ? (
                          selectedProgram.description && (
                            <p className="mt-2 max-w-2xl text-sm text-slate-500">{selectedProgram.description}</p>
                          )
                        ) : (
                          <button
                            type="button"
                            className="mt-2 flex max-w-2xl items-center gap-1.5 text-left text-sm text-slate-500 outline-none hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-[#2aaed3]"
                            onClick={() => {
                              setDescriptionDraft(selectedProgram.description || '');
                              setEditingDescription(true);
                            }}
                          >
                            <span>{selectedProgram.description || 'Add a short program description'}</span>
                            <Pencil size={12} className="shrink-0" />
                          </button>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                        <span
                          className="inline-flex items-center gap-1.5 rounded-full bg-[#e9f8fc] px-2.5 py-1 text-[11px] font-bold text-[#227f9e]"
                          title="Budget review stage. All totals use this stage's figures."
                        >
                          <History size={12} />
                          {revisionLabel(currentRevision)}
                        </span>
                        {canStartRevision && !selectedClosed && currentRevision < MAX_REVISION && (
                          <button
                            type="button"
                            className="btn btn-sm btn-light gap-1.5"
                            onClick={() => {
                              setRevisionNote('');
                              setRevisionBudget(String(Number(selectedProgram.budgetAmount || 0)));
                              setRevisionDialogOpen(true);
                            }}
                          >
                            Start {revisionLabel(currentRevision + 1)}
                          </button>
                        )}
                        {canCloseProgram && !selectedClosed && (
                          <button
                            type="button"
                            className="btn btn-sm btn-light gap-1.5"
                            onClick={handleOpenCloseSheet}
                          >
                            <Lock size={14} />
                            Close program
                          </button>
                        )}
                        {canEditSelected && (
                          <button
                            type="button"
                            className="btn btn-sm btn-light gap-1.5"
                            onClick={() => setBudgetUploadSheetOpen(true)}
                          >
                            <Upload size={14} />
                            Import budget
                          </button>
                        )}
                      </div>
                    </div>

                    {selectedClosed && (
                      <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                        <Lock size={16} className="mt-0.5 shrink-0 text-slate-500" />
                        <div>
                          <p className="font-semibold text-slate-800">
                            Closed{selectedProgram.closedAt ? ` on ${formatClosedDate(selectedProgram.closedAt, true)}` : ''}
                            {selectedProgram.closedByName ? ` by ${selectedProgram.closedByName}` : ''}
                          </p>
                          <p className="mt-0.5 text-xs">
                            This program is read-only. No new requisitions or budget changes can be made.
                          </p>
                          {selectedProgram.closureNote && (
                            <p className="mt-1 text-xs italic">“{selectedProgram.closureNote}”</p>
                          )}
                        </div>
                      </div>
                    )}

                    <dl className="mt-5 grid gap-3 sm:grid-cols-3">
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
                        <dt className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-400">
                          Total budget · {revisionLabel(currentRevision)}
                        </dt>
                        <dd className="mt-1 text-sm font-bold text-slate-800">{formatMoney(programBudget)}</dd>
                        {(selectedProgram.revisionTotals?.length || 0) > 1 && (
                          <dd className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
                            {(selectedProgram.revisionTotals || [])
                              .filter((stage) => !stage.isCurrent)
                              .map((stage) => (
                                <span
                                  key={stage.revision}
                                  title={[
                                    stage.startedByName ? `Started by ${stage.startedByName}` : '',
                                    stage.recordedLines ? `Budget lines: ${formatMoney(stage.totalAmount)}` : ''
                                  ].filter(Boolean).join(' · ') || undefined}
                                >
                                  {stage.label}:{' '}
                                  {stage.budgetAmount !== null && stage.budgetAmount !== undefined
                                    ? formatMoney(stage.budgetAmount)
                                    : 'not recorded'}{' '}
                                  →
                                </span>
                              ))}
                            <span className="font-semibold text-[#172550]">{revisionLabel(currentRevision)}</span>
                          </dd>
                        )}
                        {hasBudgetLines && Math.abs(currentBudgetTotal - programBudget) >= 1 && (
                          <dd className="mt-1 text-[11px] text-slate-500">
                            Budget lines: {formatMoney(currentBudgetTotal)}
                            {currentBudgetTotal > programBudget && (
                              <span className="font-semibold text-amber-700"> · {formatMoney(currentBudgetTotal - programBudget)} over the program budget</span>
                            )}
                          </dd>
                        )}
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
                        <dt className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-400">Program manager</dt>
                        <dd className="mt-1 truncate text-sm font-bold text-slate-800">{selectedProgram.programManagerName || 'Not assigned'}</dd>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
                        <dt className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-400">Remaining budget</dt>
                        <dd className={clsx('mt-1 text-sm font-bold', remainingBudget < 0 ? 'text-rose-600' : 'text-slate-800')}>
                          {formatMoney(remainingBudget)}
                        </dd>
                        <dd className="mt-1 text-[11px] text-slate-500">
                          {formatMoney(Number(selectedProgram.accountedTotal || 0))} accounted for
                          {remainingBudget < 0 && ' · over budget'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  <div className="p-5 sm:p-6">
                    <nav aria-label="Program plan location" className="mb-5 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                      <button
                        type="button"
                        className="rounded-md px-2 py-1 text-[#227f9e] hover:bg-[#e9f8fc]"
                        onClick={() => {
                          setSelectedOutcomeId(null);
                          setSelectedOutputId(null);
                          setSelectedActivityId(null);
                        }}
                      >
                        Program plan
                      </button>
                      {selectedProgram.type !== 'Admin' && selectedOutcome && (
                        <>
                          <ChevronRight className="size-3.5 text-slate-300" />
                          <button
                            type="button"
                            className="max-w-48 truncate rounded-md px-2 py-1 text-[#227f9e] hover:bg-[#e9f8fc]"
                            onClick={() => {
                              setSelectedOutputId(null);
                              setSelectedActivityId(null);
                            }}
                          >
                            {selectedOutcome.name}
                          </button>
                        </>
                      )}
                      {selectedProgram.type !== 'Admin' && selectedOutput && (
                        <>
                          <ChevronRight className="size-3.5 text-slate-300" />
                          <button
                            type="button"
                            className="max-w-48 truncate rounded-md px-2 py-1 text-[#227f9e] hover:bg-[#e9f8fc]"
                            onClick={() => setSelectedActivityId(null)}
                          >
                            {selectedOutput.name}
                          </button>
                        </>
                      )}
                      {selectedActivity && (
                        <>
                          <ChevronRight className="size-3.5 text-slate-300" />
                          <span className="max-w-48 truncate rounded-md px-2 py-1 text-slate-500">{selectedActivity.name}</span>
                        </>
                      )}
                    </nav>

                    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                      <div>
                        <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#2aaed3]">
                          {selectedActivity ? 'Budget level' : selectedOutput ? 'Activity level' : selectedOutcome ? 'Output level' : selectedProgram.type === 'Admin' ? 'Activity level' : 'Outcome level'}
                        </p>
                        <h3 className="mt-1 text-lg font-bold text-[#172550]">
                          {selectedActivity ? 'Budget items' : selectedOutput ? 'Activities' : selectedOutcome ? 'Outputs' : selectedProgram.type === 'Admin' ? 'Activities' : 'Outcomes'}
                        </h3>
                        <p className="mt-1 text-sm text-slate-500">
                          {selectedActivity
                            ? `Costs required to complete ${selectedActivity.name}.`
                            : selectedOutput
                              ? `The work needed to deliver ${selectedOutput.name}.`
                              : selectedOutcome
                                ? `The measurable results that support ${selectedOutcome.name}.`
                                : selectedProgram.type === 'Admin'
                                  ? 'The work carried out under this administrative program.'
                                  : 'The changes this program is expected to achieve.'}
                        </p>
                      </div>

                      {canEditSelected && !selectedActivity && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={selectedProgram.type === 'Admin' && (!adminOutcome || !adminOutput)}
                          onClick={() => {
                            if (selectedOutput && selectedOutcome) {
                              setNodeEditor({ mode: 'create', kind: 'activity', name: '', outcomeId: selectedOutcome.id, outputId: selectedOutput.id });
                            } else if (selectedOutcome) {
                              setNodeEditor({ mode: 'create', kind: 'output', name: '', outcomeId: selectedOutcome.id });
                            } else if (selectedProgram.type === 'Admin' && adminOutcome && adminOutput) {
                              setNodeEditor({ mode: 'create', kind: 'activity', name: '', outcomeId: adminOutcome.id, outputId: adminOutput.id });
                            } else {
                              setNodeEditor({ mode: 'create', kind: 'outcome', name: '' });
                            }
                          }}
                        >
                          {selectedOutput
                            ? `Add activity`
                            : selectedOutcome
                              ? 'Add output'
                              : selectedProgram.type === 'Admin'
                                ? 'Add activity'
                                : 'Add outcome'}
                        </button>
                      )}

                      {canEditSelected && selectedActivity && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            if (selectedProgram.type === 'Admin' && adminOutcome && adminOutput) {
                              addBudgetLine(adminOutcome.id, adminOutput.id, selectedActivity.id);
                            } else if (selectedOutcome && selectedOutput) {
                              addBudgetLine(selectedOutcome.id, selectedOutput.id, selectedActivity.id);
                            }
                          }}
                        >
                          Add budget item
                        </button>
                      )}
                    </div>

                    {!adminOutcome && selectedProgram.type === 'Admin' ? (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                        This program is missing its activity container. Contact support to restore it.
                      </div>
                    ) : selectedActivity ? (
                      <div className="space-y-3">
                        {selectedActivity.budgetLines.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-7 text-center text-sm text-slate-500">
                            No budget items have been added to this activity.
                          </div>
                        ) : (
                          selectedActivity.budgetLines.map((budgetLine) => (
                            <div key={budgetLine.id} className="rounded-xl border border-slate-200 bg-white p-4">
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="text-sm font-bold text-slate-900">{budgetLine.name}</p>
                                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-500">
                                    <span><strong className="font-semibold text-slate-700">Quantity:</strong> {budgetLine.quantity}</span>
                                    <span><strong className="font-semibold text-slate-700">Frequency:</strong> {budgetLine.frequency}</span>
                                    <span><strong className="font-semibold text-slate-700">Unit cost:</strong> {formatMoney(budgetLine.unitPrice)}</span>
                                    {budgetLine.units && <span><strong className="font-semibold text-slate-700">Unit:</strong> {budgetLine.units}</span>}
                                  </div>
                                  <BudgetLineHistory line={budgetLine} currentRevision={currentRevision} />
                                </div>
                                <div className="flex items-center gap-2">
                                  <div className="text-right">
                                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Total</p>
                                    <p className="text-sm font-bold text-[#172550]">{formatMoney(budgetLine.totalAmount)}</p>
                                  </div>
                                  {canEditSelected && (
                                    <RowActionsMenu
                                      editLabel="Edit budget item"
                                      onEdit={() => {
                                        if (selectedProgram.type === 'Admin' && adminOutcome && adminOutput) {
                                          openBudgetLineSheet(adminOutcome.id, adminOutput.id, selectedActivity.id, budgetLine.id);
                                        } else if (selectedOutcome && selectedOutput) {
                                          openBudgetLineSheet(selectedOutcome.id, selectedOutput.id, selectedActivity.id, budgetLine.id);
                                        }
                                      }}
                                      onRemove={() => {
                                        if (selectedProgram.type === 'Admin' && adminOutcome && adminOutput) {
                                          removeBudgetLine(adminOutcome.id, adminOutput.id, selectedActivity.id, budgetLine.id);
                                        } else if (selectedOutcome && selectedOutput) {
                                          removeBudgetLine(selectedOutcome.id, selectedOutput.id, selectedActivity.id, budgetLine.id);
                                        }
                                      }}
                                    />
                                  )}
                                </div>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    ) : selectedOutput && selectedOutcome ? (
                      <div className="space-y-3">
                        {selectedOutput.activities.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-7 text-center text-sm text-slate-500">No activities have been added to this output.</div>
                        ) : selectedOutput.activities.map((activity, index) => (
                          <div key={activity.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
                            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelectedActivityId(activity.id)}>
                              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-purple-500">Activity {index + 1}</p>
                              <p className="mt-1 truncate text-sm font-bold text-slate-900">{activity.name}</p>
                              <p className="mt-1 text-xs text-slate-500">{activity.budgetLines.length} budget items · {formatMoney(activityTotal(activity))}</p>
                            </button>
                            {canEditSelected && (
                              <RowActionsMenu
                                onEdit={() => setNodeEditor({ mode: 'edit', kind: 'activity', name: activity.name, outcomeId: selectedOutcome.id, outputId: selectedOutput.id, activityId: activity.id })}
                                onRemove={() => removeActivity(selectedOutcome.id, selectedOutput.id, activity.id)}
                              />
                            )}
                            <ChevronRight className="size-4 shrink-0 text-slate-300" />
                          </div>
                        ))}
                      </div>
                    ) : selectedOutcome ? (
                      <div className="space-y-3">
                        {selectedOutcome.outputs.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-7 text-center text-sm text-slate-500">No outputs have been added to this outcome.</div>
                        ) : selectedOutcome.outputs.map((output, index) => (
                          <div key={output.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
                            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setSelectedOutputId(output.id); setSelectedActivityId(null); }}>
                              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-blue-500">Output {index + 1}</p>
                              <p className="mt-1 truncate text-sm font-bold text-slate-900">{output.name}</p>
                              <p className="mt-1 text-xs text-slate-500">{output.activities.length} activities · {formatMoney(outputTotal(output))}</p>
                            </button>
                            {canEditSelected && (
                              <RowActionsMenu
                                onEdit={() => setNodeEditor({ mode: 'edit', kind: 'output', name: output.name, outcomeId: selectedOutcome.id, outputId: output.id })}
                                onRemove={() => removeOutput(selectedOutcome.id, output.id)}
                              />
                            )}
                            <ChevronRight className="size-4 shrink-0 text-slate-300" />
                          </div>
                        ))}
                      </div>
                    ) : selectedProgram.type === 'Admin' && adminOutcome && adminOutput ? (
                      <div className="space-y-3">
                        {adminOutput.activities.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-7 text-center text-sm text-slate-500">No activities have been added to this program.</div>
                        ) : adminOutput.activities.map((activity, index) => (
                          <div key={activity.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
                            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelectedActivityId(activity.id)}>
                              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-purple-500">Activity {index + 1}</p>
                              <p className="mt-1 truncate text-sm font-bold text-slate-900">{activity.name}</p>
                              <p className="mt-1 text-xs text-slate-500">{activity.budgetLines.length} budget items · {formatMoney(activityTotal(activity))}</p>
                            </button>
                            {canEditSelected && (
                              <RowActionsMenu
                                onEdit={() => setNodeEditor({ mode: 'edit', kind: 'activity', name: activity.name, outcomeId: adminOutcome.id, outputId: adminOutput.id, activityId: activity.id })}
                                onRemove={() => removeActivity(adminOutcome.id, adminOutput.id, activity.id)}
                              />
                            )}
                            <ChevronRight className="size-4 shrink-0 text-slate-300" />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {selectedProgram.outcomes.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-7 text-center text-sm text-slate-500">No outcomes have been added to this program.</div>
                        ) : selectedProgram.outcomes.map((outcome, index) => {
                          const activityCount = outcome.outputs.reduce((total, output) => total + output.activities.length, 0);
                          return (
                            <div key={outcome.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
                              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setSelectedOutcomeId(outcome.id); setSelectedOutputId(null); setSelectedActivityId(null); }}>
                                <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-[#2aaed3]">Outcome {index + 1}</p>
                                <p className="mt-1 truncate text-sm font-bold text-slate-900">{outcome.name}</p>
                                <p className="mt-1 text-xs text-slate-500">{outcome.outputs.length} outputs · {activityCount} activities · {formatMoney(outcomeTotal(outcome))}</p>
                              </button>
                              {canEditSelected && (
                                <RowActionsMenu
                                  onEdit={() => setNodeEditor({ mode: 'edit', kind: 'outcome', name: outcome.name, outcomeId: outcome.id })}
                                  onRemove={() => removeOutcome(outcome.id)}
                                />
                              )}
                              <ChevronRight className="size-4 shrink-0 text-slate-300" />
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className={clsx(
                      'mt-6 flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between',
                      structureDirty ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'
                    )}>
                      <div>
                        <p className={clsx('text-sm font-bold', structureDirty ? 'text-amber-900' : 'text-slate-700')}>
                          {structureDirty ? 'You have unsaved changes' : 'All plan changes are saved'}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {structureDirty ? 'Save before leaving this program.' : 'Edit or add an item to update this plan.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary shrink-0"
                        onClick={handleSaveStructure}
                        disabled={!structureDirty || savingStructure}
                      >
                        {savingStructure ? 'Saving changes…' : 'Save changes'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </div>

      <Dialog
        open={Boolean(nodeEditor)}
        onOpenChange={(open) => {
          if (!open) setNodeEditor(null);
        }}
      >
        <DialogContent className="max-w-md p-0">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              handleSaveNodeName();
            }}
          >
            <DialogHeader className="block border-b border-slate-100 py-4 pl-5 pr-14">
              <DialogTitle className="text-base font-semibold capitalize text-slate-900">
                {nodeEditor?.mode === 'create' ? 'Add' : 'Edit'} {nodeEditor?.kind}
              </DialogTitle>
              <DialogDescription className="mt-1 max-w-sm leading-5">
                {nodeEditor?.mode === 'create'
                  ? `Name this ${nodeEditor.kind} before adding it.`
                  : 'Use a short, clear name that team members will recognize.'}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 p-5">
              <div>
                <label className="form-label capitalize text-slate-900" htmlFor="plan-node-name">
                  {nodeEditor?.kind} name
                </label>
                <input
                  id="plan-node-name"
                  autoFocus
                  required
                  maxLength={160}
                  className="input"
                  value={nodeEditor?.name || ''}
                  placeholder={`Enter ${nodeEditor?.kind || 'item'} name`}
                  onChange={(event) =>
                    setNodeEditor((current) =>
                      current ? { ...current, name: event.target.value } : current
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setNodeEditor(null);
                  }}
                />
              </div>

              <div className="flex justify-end gap-2">
                <button type="button" className="btn btn-light" onClick={() => setNodeEditor(null)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary capitalize"
                  disabled={!nodeEditor?.name.trim()}
                >
                  {nodeEditor?.mode === 'create' ? `Add ${nodeEditor.kind}` : 'Save changes'}
                </button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={revisionDialogOpen} onOpenChange={setRevisionDialogOpen}>
        <DialogContent className="max-w-md p-0">
          <DialogHeader className="block border-b border-slate-100 py-4 pl-5 pr-14">
            <DialogTitle className="text-base font-semibold text-slate-900">
              Start {revisionLabel(currentRevision + 1)}
            </DialogTitle>
            <DialogDescription className="mt-1 leading-5">
              The current {revisionLabel(currentRevision)} program budget and the figures of every budget line will be
              kept for reference.
              You can then edit the lines or import the revised budget workbook. From now on, all totals and
              requisitions use the {revisionLabel(currentRevision + 1)} figures.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 p-5">
            <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <span className="font-semibold">{selectedProgram?.name}</span> · {revisionLabel(currentRevision)} program budget{' '}
              <span className="font-semibold">{formatMoney(Number(selectedProgram?.budgetAmount || 0))}</span>
              {hasBudgetLines && <> · budget lines <span className="font-semibold">{formatMoney(currentBudgetTotal)}</span></>}
            </div>
            <div>
              <label className="form-label text-slate-900" htmlFor="revision-budget">
                {revisionLabel(currentRevision + 1)} program budget (UGX)
              </label>
              <input
                id="revision-budget"
                className="input"
                type="number"
                min={0}
                step="any"
                required
                autoFocus
                value={revisionBudget}
                onChange={(event) => setRevisionBudget(event.target.value)}
              />
              {revisionBudget.trim() !== '' && Number.isFinite(Number(revisionBudget)) && (
                <p className="mt-1 text-[11px] text-slate-500">
                  {formatMoney(Number(revisionBudget))}
                  {Number(revisionBudget) !== Number(selectedProgram?.budgetAmount || 0) && (
                    <> ({Number(revisionBudget) > Number(selectedProgram?.budgetAmount || 0) ? '+' : '−'}
                      {formatMoney(Math.abs(Number(revisionBudget) - Number(selectedProgram?.budgetAmount || 0)))} vs {revisionLabel(currentRevision)})</>
                  )}
                </p>
              )}
            </div>
            <div>
              <label className="form-label text-slate-900" htmlFor="revision-note">
                Note <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="revision-note"
                className="input"
                maxLength={500}
                value={revisionNote}
                placeholder="e.g. Mid-year review approved by the board"
                onChange={(event) => setRevisionNote(event.target.value)}
              />
            </div>
            {currentRevision + 1 === MAX_REVISION && (
              <p className="text-xs text-amber-700">{revisionLabel(MAX_REVISION)} is the final review stage.</p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-light" onClick={() => setRevisionDialogOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleStartRevision}
                disabled={startingRevision || revisionBudget.trim() === ''}
              >
                {startingRevision ? 'Starting…' : `Start ${revisionLabel(currentRevision + 1)}`}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-xl p-0">
          <DialogHeader className="px-5 py-4 border-b border-slate-100">
            <DialogTitle className="text-base font-semibold text-slate-900">
              {editingProgramId ? 'Edit Program' : 'Create Program'}
            </DialogTitle>
          </DialogHeader>

          <form className="p-5 space-y-4" onSubmit={handleCreateProgram}>
            {createError && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{createError}</div>}

            <div>
              <label className="form-label text-slate-900">Program Name</label>
              <input className="input" value={programName} onChange={(event) => setProgramName(event.target.value)} placeholder="e.g. Inclusive livelihoods program" />
            </div>

            <div>
              <label className="form-label text-slate-900">Description</label>
              <textarea className="textarea" rows={3} value={programDescription} onChange={(event) => setProgramDescription(event.target.value)} placeholder="Describe the program." />
            </div>

            <div className="grid md:grid-cols-2 gap-3">
              <div>
                <label className="form-label text-slate-900">Budget Amount</label>
                <input className="input" type="number" min={0} value={budgetAmount} onChange={(event) => setBudgetAmount(event.target.value)} placeholder="0" />
              </div>
              <div>
                <label className="form-label text-slate-900">Program Manager</label>
                <select className="select" value={programManagerId} onChange={(event) => setProgramManagerId(event.target.value)}>
                  <option value="">Select manager</option>
                  {managers.map((manager) => (
                    <option key={manager.id} value={manager.id}>
                      {manager.name} {manager.role ? `(${manager.role})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="form-label text-slate-900">Program Type</label>
              {editingProgramId ? (
                <input
                  className="input"
                  value={programType === 'Admin' ? 'Administrative program' : 'Standard program'}
                  readOnly
                  title="Program type is locked after creation."
                />
              ) : (
                <div className="flex flex-col gap-2 rounded-lg border border-slate-200 p-3">
                  <label className="flex items-start gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="programType"
                      className="mt-1"
                      checked={programType === 'Activity'}
                      onChange={() => setProgramType('Activity')}
                    />
                    <span>
                      <span className="font-medium text-slate-900">Standard program</span> — outcomes, outputs, activities, and budget items.
                    </span>
                  </label>
                  <label className="flex items-start gap-2 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="programType"
                      className="mt-1"
                      checked={programType === 'Admin'}
                      onChange={() => setProgramType('Admin')}
                    />
                    <span>
                      <span className="font-medium text-slate-900">Administrative program</span> — activities and budget items only.
                    </span>
                  </label>
                </div>
              )}
            </div>

            {!editingProgramId && (
              <div className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                After creating the program, you can build its plan from the program workspace.
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="btn btn-light"
                onClick={() => {
                  setCreateOpen(false);
                  setEditingProgramId(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={creatingProgram}>
                {creatingProgram ? 'Saving...' : editingProgramId ? 'Save Changes' : 'Create Program'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={budgetSheetOpen} onOpenChange={setBudgetSheetOpen}>
        <DialogContent className="sm:max-w-xl p-0 overflow-y-auto max-h-[90vh]">
          <div className="p-6 border-b bg-slate-50/50">
            <DialogHeader>
              <DialogTitle className="text-2xl font-bold text-slate-900">Budget item</DialogTitle>
              <DialogDescription>
                Enter quantity, frequency, unit price, and units. The total is calculated automatically.
              </DialogDescription>
            </DialogHeader>
          </div>

          <div className="p-6 space-y-4">
            {budgetDraft && (
              <>
                <div>
                  <label className="form-label text-slate-900">Item name</label>
                  <input
                    className="input"
                    value={budgetDraft.name}
                    onChange={(event) => setBudgetDraft((current) => current ? { ...current, name: event.target.value } : current)}
                    placeholder="Budget item name"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="form-label text-slate-900">Quantity</label>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      step="any"
                      value={budgetDraft.quantity}
                      onChange={(event) => setBudgetDraft((current) => current ? { ...current, quantity: event.target.value } : current)}
                    />
                  </div>
                  <div>
                    <label className="form-label text-slate-900">Frequency</label>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      step="any"
                      value={budgetDraft.frequency}
                      onChange={(event) => setBudgetDraft((current) => current ? { ...current, frequency: event.target.value } : current)}
                    />
                  </div>
                  <div>
                    <label className="form-label text-slate-900">Unit Price</label>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      step="any"
                      value={budgetDraft.unitPrice}
                      onChange={(event) => setBudgetDraft((current) => current ? { ...current, unitPrice: event.target.value } : current)}
                    />
                  </div>
                  <div>
                    <label className="form-label text-slate-900">Units</label>
                    <input
                      className="input"
                      value={budgetDraft.units}
                      onChange={(event) => setBudgetDraft((current) => current ? { ...current, units: event.target.value } : current)}
                    />
                  </div>
                </div>

                <div className="rounded-lg border border-blue-100 bg-blue-50 px-4 py-3">
                  <p className="text-xs text-slate-500">Calculated Total</p>
                  <p className="text-xl font-semibold text-slate-900">{formatMoney(calculateBudgetLineTotal(budgetDraft))}</p>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" className="btn btn-light" onClick={() => setBudgetSheetOpen(false)}>
                    Cancel
                  </button>
                  <button type="button" className="btn btn-primary" onClick={handleSaveBudgetLine}>
                    Save budget item
                  </button>
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Sheet open={closeSheetOpen} onOpenChange={setCloseSheetOpen}>
        <SheetContent side="right" className="flex h-full w-full flex-col p-0 sm:max-w-[620px]">
          <div className="border-b bg-slate-50/50 p-6">
            <SheetHeader>
              <SheetTitle>Close program</SheetTitle>
              <SheetDescription>
                {selectedProgram
                  ? `Close “${selectedProgram.name}” at the end of the year. Every requisition must be finished first.`
                  : 'Select a program first.'}
              </SheetDescription>
            </SheetHeader>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-6">
            {checkingClosure && !closureCheck ? (
              <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                <LoaderCircle size={16} className="animate-spin" />
                Checking the program's requisitions…
              </div>
            ) : closureCheckError && !closureCheck ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
                Couldn't check the program: {closureCheckError.message}
              </div>
            ) : closureCheck ? (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { label: 'Requisitions', value: closureCheck.totalRequisitions, tone: 'text-slate-800' },
                    { label: 'Closed', value: closureCheck.closedRequisitions, tone: 'text-emerald-700' },
                    { label: 'Rejected', value: closureCheck.rejectedRequisitions, tone: 'text-slate-500' },
                    {
                      label: 'Still open',
                      value: closureCheck.blockers.length,
                      tone: closureCheck.blockers.length ? 'text-rose-600' : 'text-emerald-700'
                    }
                  ].map((stat) => (
                    <div key={stat.label} className="rounded-lg bg-slate-50 p-2.5">
                      <p className={clsx('text-lg font-semibold', stat.tone)}>{stat.value}</p>
                      <p className="text-[11px] text-slate-500">{stat.label}</p>
                    </div>
                  ))}
                </div>

                {closureCheck.blockers.length ? (
                  <div className="space-y-3">
                    <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                      <TriangleAlert size={16} className="mt-0.5 shrink-0" />
                      <p>
                        {closureCheck.blockers.length === 1
                          ? '1 requisition is still open.'
                          : `${closureCheck.blockers.length} requisitions are still open.`}{' '}
                        Each needs its accountability submitted and closed (or must be rejected) before the program can be closed.
                      </p>
                    </div>

                    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                      {closureCheck.blockers.map((blocker) => (
                        <li key={blocker.requisitionId} className="flex items-start justify-between gap-3 p-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900">
                              {blocker.requisitionNo ? `${blocker.requisitionNo} · ` : ''}
                              {blocker.title}
                            </p>
                            <p className="mt-0.5 text-xs text-slate-500">
                              {blocker.requestedByName || 'Unknown requester'} · {blocker.statusLabel}
                            </p>
                            <p className="mt-1 text-xs font-medium text-amber-700">{blocker.reason}</p>
                          </div>
                          <p className="shrink-0 text-sm font-semibold text-slate-700">{formatMoney(blocker.amount)}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                      <CircleCheck size={16} className="mt-0.5 shrink-0" />
                      <p>
                        {closureCheck.totalRequisitions
                          ? 'All requisitions are finished. This program can be closed.'
                          : 'This program has no requisitions. It can be closed.'}
                      </p>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                      <p className="font-semibold text-slate-800">After closing:</p>
                      <ul className="mt-1 list-inside list-disc space-y-0.5">
                        <li>No new requisitions can be raised on it.</li>
                        <li>Its budget, structure and details become read-only.</li>
                        <li>It moves to the Closed list. This can't be undone in the app.</li>
                      </ul>
                    </div>

                    <div>
                      <label className="form-label text-slate-900" htmlFor="close-program-note">
                        Note <span className="font-normal text-slate-400">(optional)</span>
                      </label>
                      <input
                        id="close-program-note"
                        className="input"
                        maxLength={500}
                        value={closeNote}
                        placeholder="e.g. 2026 programme year closed after final accountabilities"
                        onChange={(event) => setCloseNote(event.target.value)}
                      />
                    </div>
                  </div>
                )}
              </>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-slate-200 p-4">
            <button
              type="button"
              className="btn btn-sm btn-light"
              onClick={() => selectedProgram && runClosureCheck({ variables: { programId: selectedProgram.id } })}
              disabled={checkingClosure || !selectedProgram}
            >
              {checkingClosure ? 'Checking…' : 'Check again'}
            </button>
            <div className="flex gap-2">
              <button type="button" className="btn btn-sm btn-light" onClick={() => setCloseSheetOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary gap-1.5"
                onClick={handleConfirmCloseProgram}
                disabled={!closureCheck?.canClose || closingProgram || checkingClosure}
              >
                <Lock size={14} />
                {closingProgram ? 'Closing…' : 'Close program'}
              </button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={budgetUploadSheetOpen} onOpenChange={handleBudgetUploadSheetChange}>
        <SheetContent side="right" className="flex h-full w-full flex-col p-0 sm:max-w-[620px]">
          <div className="border-b bg-slate-50/50 p-6">
            <SheetHeader>
              <SheetTitle>Import budget</SheetTitle>
              <SheetDescription>
                {selectedProgram ? `Upload an Excel budget for “${selectedProgram.name}”.` : 'Select a program first.'}
              </SheetDescription>
            </SheetHeader>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-6">
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm font-semibold text-slate-900">1. Download the template</p>
              <p className="text-xs text-slate-500">
                The template follows NAD's budget workbook layout. Add the outcomes, outputs, activities and budget lines
                below the "Other direct activity costs" row; totals are calculated for you. You can also upload NAD's own
                budget workbook directly.
              </p>
              <a href={`${URL_2}/templates/budget-upload-template.xlsx`} className="btn btn-sm btn-light w-fit" download>
                Download template
              </a>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm font-semibold text-slate-900">2. Upload the completed file</p>
              <p className="text-xs text-slate-500">You'll see a preview of what will change before anything is saved.</p>
              {budgetUploadFile && (
                <p className="text-xs text-slate-700">
                  Selected: <span className="font-medium">{budgetUploadFile.name}</span>
                </p>
              )}
              <button
                type="button"
                className={clsx('btn btn-sm w-fit gap-1.5', budgetUploadFile ? 'btn-light' : 'btn-primary')}
                onClick={handleUploadBudgetClick}
                disabled={uploadingBudget || !selectedProgram}
              >
                <Upload size={14} />
                {uploadingBudget && !savingBudgetUpload
                  ? 'Reading file…'
                  : budgetUploadFile
                    ? 'Choose a different file'
                    : 'Choose Excel file'}
              </button>
              <input ref={budgetFileInputRef} type="file" accept=".xlsx" className="hidden" onChange={handleBudgetFileSelected} />
            </div>

            {!!budgetUploadErrors.length && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-rose-700">
                    Fix {budgetUploadErrors.length === 1 ? 'this error' : `these ${budgetUploadErrors.length} errors`} before uploading again:
                  </p>
                  <button type="button" className="btn btn-icon btn-xs btn-clear shrink-0 text-rose-500" onClick={() => setBudgetUploadErrors([])} aria-label="Dismiss errors">
                    <X size={14} />
                  </button>
                </div>
                <ul className="mt-2 max-h-60 list-inside list-disc space-y-1 overflow-y-auto">
                  {budgetUploadErrors.map((message, index) => (
                    <li key={`${index}-${message}`} className="text-xs text-rose-600">{message}</li>
                  ))}
                </ul>
              </div>
            )}

            {budgetPreview && (
              <div className="space-y-4 rounded-xl border border-slate-200 p-4">
                <div>
                  <p className="text-sm font-semibold text-slate-900">3. Review the changes</p>
                  <p className="text-xs text-slate-500">
                    Items are matched by name. Nothing is deleted - items not in the file stay as they are.
                  </p>
                </div>

                {budgetPreview.revisionChange && (
                  <div className="rounded-lg border border-[#bfe8f4] bg-[#e9f7fb] p-3 text-xs text-[#155e75]">
                    <p className="font-semibold">
                      Saving moves this program from {budgetPreview.revisionChange.fromLabel} to {budgetPreview.revisionChange.toLabel}.
                    </p>
                    <p className="mt-0.5">
                      The current figures are kept as {budgetPreview.revisionChange.fromLabel}, and the file's figures become the{' '}
                      {budgetPreview.revisionChange.toLabel} budget used for all totals.
                    </p>
                  </div>
                )}
                {!!budgetPreview.historyValuesImported && (
                  <p className="text-xs text-slate-500">
                    {budgetPreview.historyValuesImported} earlier-review total{budgetPreview.historyValuesImported === 1 ? '' : 's'} from
                    the file's Original / Revision I columns will be kept as history.
                  </p>
                )}
                {!!budgetPreview.warnings?.length && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                    <p className="text-xs font-semibold text-amber-800">Check before saving:</p>
                    <ul className="mt-1 list-inside list-disc space-y-1">
                      {budgetPreview.warnings.map((message, index) => (
                        <li key={`${index}-${message}`} className="text-xs text-amber-700">{message}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { label: 'New items', value: budgetPreviewGroups.newStructure.length, tone: 'text-emerald-700' },
                    { label: 'New lines', value: budgetPreviewGroups.newLines.length, tone: 'text-emerald-700' },
                    { label: 'Updated lines', value: budgetPreviewGroups.updatedLines.length, tone: 'text-amber-700' },
                    { label: 'Unchanged lines', value: budgetPreviewGroups.unchangedLines.length, tone: 'text-slate-500' }
                  ].map((stat) => (
                    <div key={stat.label} className="rounded-lg bg-slate-50 p-2.5">
                      <p className={clsx('text-lg font-semibold', stat.tone)}>{stat.value}</p>
                      <p className="text-[11px] text-slate-500">{stat.label}</p>
                    </div>
                  ))}
                </div>

                {!budgetPreviewHasChanges && (
                  <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
                    This file matches the current budget - there is nothing to save.
                  </p>
                )}

                {!!budgetPreviewGroups.updatedLines.length && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">Updated budget lines</p>
                    <ul className="space-y-2">
                      {budgetPreviewGroups.updatedLines.map((change, index) => (
                        <BudgetLinePreviewRow key={`updated-${index}`} change={change} />
                      ))}
                    </ul>
                  </div>
                )}

                {!!budgetPreviewGroups.newStructure.length && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">New outcomes, outputs &amp; activities</p>
                    <ul className="space-y-1.5">
                      {budgetPreviewGroups.newStructure.map((change, index) => (
                        <li key={`structure-${index}`} className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                          <span className="badge badge-xs badge-outline badge-success mr-2">
                            {BUDGET_CHANGE_LEVEL_LABEL[change.level]}
                          </span>
                          <span className="text-sm text-slate-900">{change.name}</span>
                          {change.path && <p className="text-[11px] text-slate-500">{change.path}</p>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {!!budgetPreviewGroups.newLines.length && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">New budget lines</p>
                    <ul className="space-y-2">
                      {budgetPreviewGroups.newLines.map((change, index) => (
                        <BudgetLinePreviewRow key={`new-${index}`} change={change} />
                      ))}
                    </ul>
                  </div>
                )}

                {!!budgetPreviewGroups.unchangedLines.length && (
                  <div className="space-y-2">
                    <button
                      type="button"
                      className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500"
                      onClick={() => setShowUnchangedLines((value) => !value)}
                    >
                      <ChevronRight size={14} className={clsx('transition-transform', showUnchangedLines && 'rotate-90')} />
                      Unchanged budget lines ({budgetPreviewGroups.unchangedLines.length})
                    </button>
                    {showUnchangedLines && (
                      <ul className="space-y-2">
                        {budgetPreviewGroups.unchangedLines.map((change, index) => (
                          <BudgetLinePreviewRow key={`unchanged-${index}`} change={change} />
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 border-t p-6">
            <button type="button" className="btn btn-light" onClick={() => handleBudgetUploadSheetChange(false)}>
              {budgetPreview ? 'Cancel' : 'Close'}
            </button>
            {budgetPreview && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSaveBudgetUpload}
                disabled={savingBudgetUpload || uploadingBudget || !budgetPreviewHasChanges}
              >
                {savingBudgetUpload ? 'Saving…' : 'Save changes'}
              </button>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </Container>
  );
};

export default ProjectsPage;
