import { Route, Routes } from 'react-router'
import { PlainLayout } from './components/PlainLayout'
import { AccountPage } from './features/auth/AccountPage'
import { ForgotPage } from './features/auth/ForgotPage'
import { GuestsOnly, SignedInOnly } from './features/auth/guards'
import { LoginPage } from './features/auth/LoginPage'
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
import { MoneyPage } from './features/money/MoneyPage'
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
        <Route path="/invite/:code" element={<InvitePage />} />
        <Route element={<SignedInOnly />}>
          <Route path="/" element={<StartPage />} />
          <Route path="/households" element={<HouseholdsPage />} />
          <Route path="/households/new" element={<CreateHouseholdPage />} />
          <Route path="/account" element={<AccountPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
      <Route element={<SignedInOnly />}>
        <Route path="/h/:hid" element={<HouseholdLayout />}>
          <Route index element={<HomePage />} />
          <Route path="money" element={<MoneyPage />} />
          <Route path="household" element={<HouseholdPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  )
}
