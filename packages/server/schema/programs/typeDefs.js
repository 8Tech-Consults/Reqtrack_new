const programsTypeDefs = `#graphql
  enum ProgramType {
    Activity
    Admin
  }

  type ProgramManager {
    id: ID!
    name: String!
    role: String
  }

  type ProgramBudgetLine {
    id: ID!
    name: String!
    quantity: Float!
    frequency: Float!
    unitPrice: Float!
    units: String
    totalAmount: Float!
    sortOrder: Int!
    "Frozen figures from earlier review stages (Original, Revision I). The fields above are the current stage."
    revisions: [ProgramBudgetLineRevision!]
  }

  "A budget line's figures in a completed review stage."
  type ProgramBudgetLineRevision {
    revision: Int!
    label: String!
    quantity: Float
    frequency: Float
    unitPrice: Float
    units: String
    totalAmount: Float!
    "false when only the stage total is known (imported from NAD's budget workbook)"
    hasBreakdown: Boolean!
  }

  "Budget total of one review stage of a program."
  type ProgramRevisionTotal {
    revision: Int!
    label: String!
    isCurrent: Boolean!
    totalAmount: Float!
    "Lines that have figures for this stage; 0 means the stage was never recorded line by line."
    recordedLines: Int!
    "The program budget amount set for this stage (null if it was never recorded)."
    budgetAmount: Float
    startedAt: String
    startedByName: String
    note: String
    source: String
  }

  type ProgramActivity {
    id: ID!
    name: String!
    sortOrder: Int!
    budgetLines: [ProgramBudgetLine!]!
  }

  type ProgramOutput {
    id: ID!
    name: String!
    sortOrder: Int!
    activities: [ProgramActivity!]!
  }

  type ProgramOutcome {
    id: ID!
    name: String!
    sortOrder: Int!
    outputs: [ProgramOutput!]!
  }

  type Program {
    id: ID!
    name: String!
    description: String
    budgetAmount: Float!
    "Sum of the current (latest review) budget lines - use this for calculations."
    budgetTotal: Float
    "Total accounted for in submitted accountabilities on this program's requisitions."
    accountedTotal: Float
    "0 = Original, 1 = Revision I, 2 = Revision II"
    currentRevision: Int
    currentRevisionLabel: String
    revisionTotals: [ProgramRevisionTotal!]
    programManagerId: ID
    programManagerName: String
    status: String!
    type: ProgramType!
    createdAt: String!
    outcomes: [ProgramOutcome!]!
  }

  type ProgramMutationResponse {
    success: Boolean!
    message: String!
    program: Program
  }

  type ProgramStructureResponse {
    success: Boolean!
    message: String!
  }

  type ProgramBudgetUploadChange {
    level: String!
    action: String!
    path: String
    name: String!
    units: String
    unitPrice: Float
    quantity: Float
    frequency: Float
    totalAmount: Float
    previousUnits: String
    previousUnitPrice: Float
    previousQuantity: Float
    previousFrequency: Float
    previousTotalAmount: Float
  }

  type ProgramBudgetUploadResponse {
    success: Boolean!
    message: String!
    dryRun: Boolean
    changes: [ProgramBudgetUploadChange!]
    createdBudgetLines: Int
    updatedBudgetLines: Int
    unchangedBudgetLines: Int
    errors: [String!]
    warnings: [String!]
    "Set when saving this upload moves the program to a later review stage."
    revisionChange: ProgramRevisionChange
    "How many earlier-stage totals (Original / Revision I columns) the upload records as history."
    historyValuesImported: Int
  }

  type ProgramRevisionChange {
    from: Int!
    fromLabel: String!
    to: Int!
    toLabel: String!
  }

  type ProgramBudgetLineMutationResponse {
    success: Boolean!
    message: String!
    budgetLine: ProgramBudgetLine
  }

  input CreateProgramBudgetLineInput {
    activityId: ID!
    name: String!
    quantity: Float
    frequency: Float
    unitPrice: Float
    units: String!
  }

  input ProgramBudgetLineInput {
    id: ID
    name: String!
    quantity: Float!
    frequency: Float!
    unitPrice: Float!
    units: String!
    totalAmount: Float
    sortOrder: Int!
  }

  input ProgramActivityInput {
    id: ID
    name: String!
    sortOrder: Int!
    budgetLines: [ProgramBudgetLineInput!]!
  }

  input ProgramOutputInput {
    id: ID
    name: String!
    sortOrder: Int!
    activities: [ProgramActivityInput!]!
  }

  input ProgramOutcomeInput {
    id: ID
    name: String!
    sortOrder: Int!
    outputs: [ProgramOutputInput!]!
  }

  input ProgramInput {
    id: ID
    name: String!
    description: String
    budgetAmount: Float!
    programManagerId: ID
    status: String
    type: ProgramType
  }

  input SaveProgramStructureInput {
    programId: ID!
    outcomes: [ProgramOutcomeInput!]!
  }

  type Query {
    programs: [Program!]!
    programManagers: [ProgramManager!]!
  }

  type Mutation {
    createProgram(input: ProgramInput!): ProgramMutationResponse!
    saveProgramStructure(input: SaveProgramStructureInput!): ProgramStructureResponse!
    deleteProgram(id: ID!): ProgramMutationResponse!
    uploadProgramBudget(programId: ID!, file: Upload!, dryRun: Boolean): ProgramBudgetUploadResponse!
    createProgramBudgetLine(input: CreateProgramBudgetLineInput!): ProgramBudgetLineMutationResponse!
    "Freeze the current figures as the current stage and move the program to the next review."
    startBudgetRevision(programId: ID!, budgetAmount: Float!, note: String): ProgramMutationResponse!
  }
`;

export default programsTypeDefs;