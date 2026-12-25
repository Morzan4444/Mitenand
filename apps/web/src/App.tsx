import { Navigate, Route, Routes } from 'react-router'
import { PlainLayout } from './components/PlainLayout'
import { AccountPage } from './features/auth/AccountPage'
import { AccountDeletedPage, DeleteAccountPage } from './features/auth/DeleteAccountPage'
import { ForgotPage } from './features/auth/ForgotPage'
import { GuestsOnly, SignedInOnly } from './features/auth/guards'
import { LoginPage } from './features/auth/LoginPage'
import { OperatorPage } from './features/auth/OperatorPage'
import { RegisterPage } from './features/auth/RegisterPage'
import { ResetPage } from './features/auth/ResetPage'
import { VerifyPage } from './features/auth/VerifyPage'
import { CreateHouseholdPage } from './features/household/CreateHouseholdPage'
import { HomePage } from './features/household/HomePage'
import { HouseholdLayout } from './features/household/HouseholdLayout'
import { HouseholdPage } from './features/household/HouseholdPage'
import { HouseholdsPage } from './features/household/HouseholdsPage'
import { InvitePage } from './features/household/InvitePage'
import { StartPage } from './features/household/StartPage'
import { ExitPage } from './features/exit/ExitPage'
import { SettlementEntryPage } from './features/exit/SettlementEntryPage'
import { SettlementPage } from './features/exit/SettlementPage'
import { WaivePage, WriteOffPage } from './features/exit/SettlePages'
import { EditTaskPage } from './features/lists/EditTaskPage'
import { ListsLayout } from './features/lists/ListsLayout'
import { NewTaskPage } from './features/lists/NewTaskPage'
import { ShoppingPage } from './features/lists/ShoppingPage'
import { TasksPage } from './features/lists/TasksPage'
import { DeletedPage } from './features/money/DeletedPage'
import { EditEntryPage } from './features/money/EditEntryPage'
import { EntryPage } from './features/money/EntryPage'
import { MoneyPage } from './features/money/MoneyPage'
import { NewExpensePage } from './features/money/NewExpensePage'
import { NewPaymentPage } from './features/money/NewPaymentPage'
import { EditTemplatePage } from './features/recurring/EditTemplatePage'
import { NewTemplatePage } from './features/recurring/NewTemplatePage'
import { RecurringPage } from './features/recurring/RecurringPage'
import { NotFoundPage } from './components/NotFoundPage'
import { useNewVersion } from './pwa'

export function App() {
  useNewVersion()
  return (
    <Routes>
      <Route element={<PlainLayout />}>
        <Route element={<GuestsOnly />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
        </Route>
        <Route path="/forgot" element={<ForgotPage />} />
        <Route path="/verify" element={<VerifyPage />} />
        <Route path="/reset" element={<ResetPage />} />
        <Route path="/account/deleted" element={<AccountDeletedPage />} />
        <Route path="/invite/:code" element={<InvitePage />} />
        <Route element={<SignedInOnly />}>
          <Route path="/" element={<StartPage />} />
          <Route path="/households" element={<HouseholdsPage />} />
          <Route path="/households/new" element={<CreateHouseholdPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/account/delete" element={<DeleteAccountPage />} />
          <Route path="/operator" element={<OperatorPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
      <Route element={<SignedInOnly />}>
        <Route path="/h/:hid" element={<HouseholdLayout />}>
          <Route index element={<HomePage />} />
          <Route path="money" element={<MoneyPage />} />
          <Route path="money/new" element={<NewExpensePage />} />
          <Route path="money/payment" element={<NewPaymentPage />} />
          <Route path="money/deleted" element={<DeletedPage />} />
          <Route path="money/entries/:eid" element={<EntryPage />} />
          <Route path="money/entries/:eid/edit" element={<EditEntryPage />} />
          <Route path="money/recurring" element={<RecurringPage />} />
          <Route path="money/recurring/new" element={<NewTemplatePage />} />
          <Route path="money/recurring/:rid" element={<EditTemplatePage />} />
          <Route path="lists" element={<ListsLayout />}>
            <Route index element={<Navigate to="shopping" replace />} />
            <Route path="shopping" element={<ShoppingPage />} />
            <Route path="tasks" element={<TasksPage />} />
            <Route path="tasks/new" element={<NewTaskPage />} />
            <Route path="tasks/:tid" element={<EditTaskPage />} />
          </Route>
          <Route path="members/:mid/exit" element={<ExitPage />} />
          <Route path="members/:mid/settlement" element={<SettlementPage />} />
          <Route path="members/:mid/settlement/entries/:eid" element={<SettlementEntryPage />} />
          <Route path="members/:mid/write-off" element={<WriteOffPage />} />
          <Route path="members/:mid/waive" element={<WaivePage />} />
          <Route path="household" element={<HouseholdPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  )
}
