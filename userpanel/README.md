# AngelX - USDT Exchange Platform

A modern, full-stack cryptocurrency exchange platform built with Next.js 15 and Express.

## Features

### User Features
- ✅ Email OTP authentication
- ✅ Profile management
- ✅ Bank card binding
- ✅ USDT deposit (TRC20/ERC20)
- ✅ USDT withdrawal/selling
- ✅ Transaction history
- ✅ Wallet management
- ✅ Referral system
- ✅ Account statements

### Admin Features
- ✅ Secure admin dashboard
- ✅ User management
- ✅ Deposit approval system
- ✅ Withdrawal request management
- ✅ Transaction monitoring
- ✅ Platform settings configuration
- ✅ Wallet adjustments
- ✅ Real-time statistics

## Tech Stack

- **Frontend**: Next.js 15 (App Router), React 19
- **Backend**: Express API
- **Authentication**: JWT tokens, HTTP-only cookies
- **Styling**: CSS Modules

## Prerequisites

- Node.js 18+ installed

## Setup Instructions

### 1. Clone the repository

```bash
git clone <repository-url>
cd angelx
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Configure the required environment variables in your deployment environment (`.env` is gitignored and never committed).

### 4. Run the development server

```bash
npm run dev
```

The app will be available at [http://localhost:3000](http://localhost:3000)

## API Routes

### User APIs
- `POST /api/auth/send-otp` - Send OTP to email
- `POST /api/auth/verify-otp` - Verify OTP and login
- `GET /api/auth/me` - Get current user
- `GET /api/wallet` - Get wallet balance
- `POST /api/bank-card` - Add bank card
- `GET /api/bank-card` - Get user's bank cards
- `DELETE /api/bank-card` - Delete bank card
- `POST /api/select-bank` - Select default bank
- `POST /api/admin/deposit` - Submit deposit request
- `POST /api/admin/selling-request` - Submit withdrawal request
- `GET /api/history` - Get transaction history
- `GET /api/statements` - Get account statements
- `GET /api/settings` - Get platform settings
- `GET /api/deposit-info` - Get deposit addresses

### Admin APIs
- `POST /api/admin/login` - Admin login
- `POST /api/admin/logout` - Admin logout
- `GET /api/admin/check-session` - Check admin session
- `GET /api/admin/me` - Get admin info
- `GET /api/admin/stats` - Get dashboard statistics
- `GET /api/admin/users` - Get all users
- `POST /api/admin/users/adjust-wallet` - Adjust user wallet
- `GET /api/admin/transactions` - Get all transactions
- `GET /api/admin/pending-deposits` - Get pending deposits
- `POST /api/admin/confirm-deposit` - Confirm deposit
- `POST /api/admin/reject-deposit` - Reject deposit
- `GET /api/admin/pending-selling-requests` - Get pending withdrawals
- `POST /api/admin/confirm-selling-request` - Confirm withdrawal
- `POST /api/admin/reject-selling-request` - Reject withdrawal
- `GET /api/admin/settings` - Get settings
- `PUT /api/admin/settings` - Update settings
- `GET /api/admin/profile` - Get admin profile
- `PUT /api/admin/profile` - Update admin password

## Project Structure

```
angelx/
├── backend/
├── adminpanel/
└── userpanel/
```

## Useful Commands

```bash
# Development
npm run dev              # Start dev server
npm run build           # Build for production
npm run start           # Start production server

# Linting
npm run lint           # Run Next.js linter
```

## Production Deployment

### Environment Variables
Set all required secrets in your hosting provider's environment settings:
- Use a strong random string for `JWT_SECRET` and `REFRESH_SECRET`
- Set `NODE_ENV="production"`

### Build and Deploy

```bash
npm run build
npm run start
```

Or deploy to Vercel:

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone)

## Security Notes

- Always use HTTPS in production
- Keep JWT_SECRET secure and random
- Use environment variables for sensitive data
- Enable CORS protection
- Implement rate limiting for APIs
- Regular security audits

## License

Private/Proprietary

## Support

For issues and questions, please contact the development team.

