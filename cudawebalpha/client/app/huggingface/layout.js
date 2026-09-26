'use client';

import AppLayout from '@/components/layouts/AppLayout';

export default function HuggingFaceLayout({ children }) {
  return (
    <AppLayout
      currentProject={null}
      requireAuth={true}
      showNavbar={false}
      sidebarWidthExpanded={240}>
      {children}
    </AppLayout>
  );
}

