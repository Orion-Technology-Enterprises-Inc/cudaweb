'use client';

import AppLayout from '@/components/layouts/AppLayout';

export default function DashboardLayout({ children }) {
  return (
    <AppLayout
      currentProject={null}
      requireAuth={true}
      projects={[]}
      sidebarWidthExpanded={260}>
      {children}
    </AppLayout>
  );
}




