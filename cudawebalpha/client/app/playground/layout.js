'use client';

import AppLayout from '@/components/layouts/AppLayout';

export default function PlaygroundLayout({ children }) {
  return (
    <AppLayout
      currentProject={null}
      requireAuth={false}
      projects={[]}
      sidebarWidthExpanded={260}>
      {children}
    </AppLayout>
  );
}




