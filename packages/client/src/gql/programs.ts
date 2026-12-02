import { gql } from '@apollo/client';

export const GET_PROGRAMS = gql`
  query Programs {
    programs {
      id
      name
      description
      budgetAmount
      budgetTotal
      accountedTotal
      currentRevision
      currentRevisionLabel
      revisionTotals {
        revision
        label
        isCurrent
        totalAmount
        recordedLines
        budgetAmount
        startedAt
        startedByName
        note
        source
      }
      programManagerId
      programManagerName
      status
      closedAt
      closedByName
      closureNote
      type
      createdAt
      outcomes {
        id
        name
        sortOrder
        outputs {
          id
          name
          sortOrder
          activities {
            id
            name
            sortOrder
            budgetLines {
              id
              name
              quantity
              frequency
              unitPrice
              units
              totalAmount
              sortOrder
              revisions {
                revision
                label
                quantity
                frequency
                unitPrice
                units
                totalAmount
                hasBreakdown
              }
            }
          }
        }
      }
    }
  }
`;

export const START_BUDGET_REVISION = gql`
  mutation StartBudgetRevision($programId: ID!, $budgetAmount: Float!, $note: String) {
    startBudgetRevision(programId: $programId, budgetAmount: $budgetAmount, note: $note) {
      success
      message
    }
  }
`;

export const PROGRAM_CLOSURE_CHECK = gql`
  query ProgramClosureCheck($programId: ID!) {
    programClosureCheck(programId: $programId) {
      programId
      programName
      alreadyClosed
      canClose
      totalRequisitions
      closedRequisitions
      rejectedRequisitions
      blockers {
        requisitionId
        requisitionNo
        title
        status
        statusLabel
        accountabilityStatus
        requestedByName
        amount
        reason
      }
    }
  }
`;

export const CLOSE_PROGRAM = gql`
  mutation CloseProgram($programId: ID!, $note: String) {
    closeProgram(programId: $programId, note: $note) {
      success
      message
    }
  }
`;

export type ProgramClosureBlocker = {
  requisitionId: string;
  requisitionNo?: string | null;
  title: string;
  status: string;
  statusLabel: string;
  accountabilityStatus?: string | null;
  requestedByName?: string | null;
  amount: number;
  reason: string;
};

export type ProgramClosureCheck = {
  programId: string;
  programName: string;
  alreadyClosed: boolean;
  canClose: boolean;
  totalRequisitions: number;
  closedRequisitions: number;
  rejectedRequisitions: number;
  blockers: ProgramClosureBlocker[];
};

export const GET_PROGRAM_MANAGERS = gql`
  query ProgramManagers {
    programManagers {
      id
      name
      role
    }
  }
`;

export const CREATE_PROGRAM = gql`
  mutation CreateProgram($input: ProgramInput!) {
    createProgram(input: $input) {
      success
      message
      program {
        id
        name
        description
        budgetAmount
        programManagerId
        programManagerName
        status
        type
        createdAt
      }
    }
  }
`;

export const DELETE_PROGRAM = gql`
  mutation DeleteProgram($id: ID!) {
    deleteProgram(id: $id) {
      success
      message
    }
  }
`;

export const SAVE_PROGRAM_STRUCTURE = gql`
  mutation SaveProgramStructure($input: SaveProgramStructureInput!) {
    saveProgramStructure(input: $input) {
      success
      message
    }
  }
`;

export type ProgramManager = {
  id: string;
  name: string;
  role?: string | null;
};

export type ProgramBudgetLine = {
  id: string;
  name: string;
  quantity: number;
  frequency: number;
  unitPrice: number;
  units: string;
  totalAmount: number;
  sortOrder: number;
  /** Frozen figures of earlier review stages; the fields above are the current stage. */
  revisions?: ProgramBudgetLineRevision[] | null;
};

export type ProgramBudgetLineRevision = {
  revision: number;
  label: string;
  quantity?: number | null;
  frequency?: number | null;
  unitPrice?: number | null;
  units?: string | null;
  totalAmount: number;
  hasBreakdown: boolean;
};

export type ProgramRevisionTotal = {
  revision: number;
  label: string;
  isCurrent: boolean;
  totalAmount: number;
  recordedLines: number;
  /** Program budget amount set for this stage. */
  budgetAmount?: number | null;
  startedAt?: string | null;
  startedByName?: string | null;
  note?: string | null;
  source?: string | null;
};

export type ProgramActivity = {
  id: string;
  name: string;
  sortOrder: number;
  budgetLines: ProgramBudgetLine[];
};

export type ProgramOutput = {
  id: string;
  name: string;
  sortOrder: number;
  activities: ProgramActivity[];
};

export type ProgramOutcome = {
  id: string;
  name: string;
  sortOrder: number;
  outputs: ProgramOutput[];
};

export type ProgramRecord = {
  id: string;
  name: string;
  description?: string | null;
  budgetAmount: number;
  /** Sum of the current (latest review) budget lines. */
  budgetTotal?: number | null;
  /** Total accounted for in submitted accountabilities on this program's requisitions. */
  accountedTotal?: number | null;
  currentRevision?: number | null;
  currentRevisionLabel?: string | null;
  revisionTotals?: ProgramRevisionTotal[] | null;
  programManagerId?: string | null;
  programManagerName?: string | null;
  /** 'active' or 'closed' */
  status: string;
  closedAt?: string | null;
  closedByName?: string | null;
  closureNote?: string | null;
  type: 'Activity' | 'Admin';
  createdAt: string;
  outcomes: ProgramOutcome[];
};

export const UPLOAD_PROGRAM_BUDGET = gql`
  mutation UploadProgramBudget($programId: ID!, $file: Upload!, $dryRun: Boolean) {
    uploadProgramBudget(programId: $programId, file: $file, dryRun: $dryRun) {
      success
      message
      dryRun
      changes {
        level
        action
        path
        name
        units
        unitPrice
        quantity
        frequency
        totalAmount
        previousUnits
        previousUnitPrice
        previousQuantity
        previousFrequency
        previousTotalAmount
      }
      createdBudgetLines
      updatedBudgetLines
      unchangedBudgetLines
      errors
      warnings
      revisionChange {
        from
        fromLabel
        to
        toLabel
      }
      historyValuesImported
    }
  }
`;

export type ProgramBudgetUploadChange = {
  level: 'outcome' | 'output' | 'activity' | 'budgetLine';
  action: 'new' | 'updated' | 'unchanged';
  path?: string | null;
  name: string;
  units?: string | null;
  unitPrice?: number | null;
  quantity?: number | null;
  frequency?: number | null;
  totalAmount?: number | null;
  previousUnits?: string | null;
  previousUnitPrice?: number | null;
  previousQuantity?: number | null;
  previousFrequency?: number | null;
  previousTotalAmount?: number | null;
};

export type ProgramBudgetUploadResult = {
  success: boolean;
  message: string;
  dryRun?: boolean | null;
  changes?: ProgramBudgetUploadChange[] | null;
  createdBudgetLines?: number | null;
  updatedBudgetLines?: number | null;
  unchangedBudgetLines?: number | null;
  errors?: string[] | null;
  warnings?: string[] | null;
  revisionChange?: { from: number; fromLabel: string; to: number; toLabel: string } | null;
  historyValuesImported?: number | null;
};

export const CREATE_PROGRAM_BUDGET_LINE = gql`
  mutation CreateProgramBudgetLine($input: CreateProgramBudgetLineInput!) {
    createProgramBudgetLine(input: $input) {
      success
      message
      budgetLine {
        id
        name
        quantity
        frequency
        unitPrice
        units
        totalAmount
        sortOrder
      }
    }
  }
`;

export type CreateProgramBudgetLineResult = {
  success: boolean;
  message: string;
  budgetLine?: ProgramBudgetLine | null;
};