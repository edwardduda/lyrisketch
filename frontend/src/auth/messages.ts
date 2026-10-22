export function authMessage(error: unknown): string {
  const e = error as { code?: string; message?: string; status?: number }
  if (e.code === 'email_address_not_authorized') return 'Email delivery is currently limited to approved test addresses. Please contact the site owner.'
  if (e.status === 429 || e.code?.includes('rate_limit') || e.code === 'over_email_send_rate_limit') return 'Too many attempts. Please wait a little before trying again.'
  if (e.code === 'email_not_confirmed') return 'Confirm your email before signing in. You can resend the confirmation below.'
  if (e.code === 'invalid_credentials') return 'Email or password is incorrect.'
  if (e.code === 'otp_expired') return 'This email link has expired or has already been used. Request a new one.'
  return e.message ?? 'Something went wrong. Please try again.'
}
