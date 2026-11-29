import './globals.css';

import { AuthProvider } from '@/hooks/useAuth';
import I18nProvider from '@/components/I18nProvider';
import { Provider } from 'jotai';
import ThemeRegistry from '@/components/ThemeRegistry';
import { Toaster } from 'sonner';
import BootstrapProgressProvider from '@/components/BootstrapProgressProvider';
import ConfirmDialogHost from '@/components/common/ConfirmDialogHost';

export const metadata = {
  title: 'cudaweb',
  description: 'Distributed CUDA inference and fine-tuning on your own GPUs.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <Provider>
          <ThemeRegistry>
            <I18nProvider>
              <AuthProvider>
                {children}
                <Toaster richColors position="top-right" duration={4000} />
                <BootstrapProgressProvider />
                <ConfirmDialogHost />
              </AuthProvider>
            </I18nProvider>
          </ThemeRegistry>
        </Provider>
      </body>
    </html>
  );
}
