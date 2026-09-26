import './globals.css';

import { AuthProvider } from '@/hooks/useAuth';
import I18nProvider from '@/components/I18nProvider';
import { Provider } from 'jotai';
import ThemeRegistry from '@/components/ThemeRegistry';
import { Toaster } from 'sonner';
import BootstrapProgressProvider from '@/components/BootstrapProgressProvider';

export const metadata = {
  title: 'cudaweb',
  description: '一个强大的 LLM 数据集生成工具',
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <Provider>
          <ThemeRegistry>
            <I18nProvider>
              <AuthProvider>
                {children}
                <Toaster richColors position="top-right" duration={1000} />
                <BootstrapProgressProvider />
              </AuthProvider>
            </I18nProvider>
          </ThemeRegistry>
        </Provider>
      </body>
    </html>
  );
}
