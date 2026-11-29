/**
 * Page titles shown in the top bar.
 *
 * The top bar is the one place a page's title appears; pages render their
 * description and actions under it (components/common/PageHeader) rather than
 * repeating the title in a heading of their own. `scope` mirrors the sidebar
 * group the page sits in, so the bar also tells you where you are.
 */

const TOP_LEVEL_PAGES = [
  { prefix: '/dashboard', title: 'Dashboard', scope: 'Overview' },
  { prefix: '/projects-list', title: 'Projects', scope: 'Build' },
  { prefix: '/file-management', title: 'File Management', scope: 'Build' },
  { prefix: '/trained-models', title: 'Trained Models', scope: 'Build' },
  { prefix: '/train', title: 'Training', scope: 'Build' },
  { prefix: '/huggingface', title: 'Model Library', scope: 'Build' },
  { prefix: '/playground', title: 'Playground', scope: 'Build' },
  { prefix: '/dataset-square', title: 'Dataset Square', scope: 'Build' },
  { prefix: '/cudawebdc', title: 'cudawebDC', scope: 'Compute' },
  { prefix: '/robotics', title: 'Robotics', scope: 'Compute' },
  { prefix: '/omniverse', title: 'Omniverse', scope: 'Compute' },
  { prefix: '/organization', title: 'Organization', scope: 'Workspace' },
  { prefix: '/messages', title: 'Messages', scope: 'Workspace' },
  { prefix: '/api-manager', title: 'API Manager', scope: 'Workspace' },
  { prefix: '/profile', title: 'Profile', scope: 'Account' },
  { prefix: '/in-progress', title: 'Preview', scope: 'Labs' }
];

// Project sub-page leaf segment -> breadcrumb tail.
const PROJECT_PAGES = {
  dashboard: 'Dashboard',
  'file-management': 'Shared Files',
  'text-split': 'Text Split',
  images: 'Images',
  questions: 'Questions',
  datasets: 'Datasets',
  'multi-turn': 'Multi-turn Datasets',
  'image-datasets': 'Image Datasets',
  distill: 'Distill',
  playground: 'Playground',
  tasks: 'Tasks',
  settings: 'Settings'
};

export function getPageMeta(pathname = '') {
  const match = TOP_LEVEL_PAGES.find(
    page => pathname === page.prefix || pathname.startsWith(`${page.prefix}/`)
  );
  return match ?? { title: 'cudaweb', scope: 'Workspace' };
}

/** Title for the current page inside /projects/[id]/..., walking up past ids. */
export function getProjectPageTitle(pathname = '') {
  const segments = pathname.split('/').filter(Boolean).slice(2);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (PROJECT_PAGES[segments[i]]) return PROJECT_PAGES[segments[i]];
  }
  return 'Overview';
}
