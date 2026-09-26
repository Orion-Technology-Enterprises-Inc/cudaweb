'use client';

import AppLayout from '@/components/layouts/AppLayout';

export default function ProjectsListLayout({ children }) {
  return (
    <AppLayout
      currentProject={null}
      requireAuth={false}
      showNavbar={true}
      projects={[]}
      sidebarWidthExpanded={260}>
      {children}
    </AppLayout>
  );
}




