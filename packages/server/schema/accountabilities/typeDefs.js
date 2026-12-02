const accountabilitiesTypeDefs = `#graphql

  type AccountabilityItem {
    id: ID!
    accountabilityId: ID!
    requisitionItemId: ID
    description: String!
    accountedAmount: Float!
    bankCharges: Float!
    invoiceName: String
    proofOfPaymentName: String
    receiptName: String
    sortOrder: Int
  }

  enum StatusEnum {
    Draft
    Pending
    Reviewed
    Amend
    Rejected
    Closed
  }

  type AccountabilityRecord {
    id: ID!
    requisitionId: ID!
    requisition: Requisition
    reportedById: ID!
    reportedBy: User!
    status: String!
    reportDate: String
    summary: String
    narrativeReport: String
    attachments: [String!]
    totalAccountedAmount: Float!
    varianceAmount: Float!
    "Deposit receipt for the unspent balance; required to submit when varianceAmount is above zero."
    varianceReceiptName: String
    reviewedBy: User
    reviewedAt: String
    reviewNotes: String
    createdAt: String!
    items: [AccountabilityItem!]!
  }

  type AccountabilityMutationResponse {
    success: Boolean!
    message: String!
    accountability: AccountabilityRecord
  }

  input AccountabilityItemInput {
    id: ID
    requisitionItemId: ID
    description: String!
    accountedAmount: Float!
    bankCharges: Float
    invoice: Upload
    proofOfPayment: Upload
    receipt: Upload
  }

  input AccountabilityInput {
    id: ID
    requisitionId: ID!
    reportDate: String
    summary: String
    narrativeReport: Upload
    "Deposit receipt for the unspent balance (required to submit when the variance is above zero)."
    varianceReceipt: Upload
    status: String
    items: [AccountabilityItemInput!]!
  }

  extend type Query {
    accountabilities(limit: Int, offset: Int, search: String, requisitionId: ID): [AccountabilityRecord!]!
    accountability(id: ID!): AccountabilityRecord
  }

  extend type Mutation {
    saveAccountability(input: AccountabilityInput!): AccountabilityMutationResponse!
    "varianceReceipt: the deposit receipt, needed when the reporter submits with a variance above zero and none is on file."
    updateAccountabilityStatus(id: ID!, status: String!, notes: String, varianceReceipt: Upload): AccountabilityRecord!
    deleteAccountability(id: ID!): Boolean!
  }
`;

export default accountabilitiesTypeDefs;
