import { BRAND } from "../../brand/brand.ts";
import type { Duotone } from "../../brand/duotone.ts";

export type TemplateCategory = "Websites" | "Apps" | "Dashboards" | "Internal tools";
export type ArtKind = "phone" | "browser" | "dashboard" | "cards" | "board";

export interface Template {
  id: string;
  title: string;
  category: TemplateCategory;
  tag: string;
  description: string;
  /** The first message of the new project. */
  prompt: string;
  art: { kind: ArtKind; colors: Duotone };
}

/** Well-written first messages. The AI writes each app afresh; none is a copy of fixed code. */
export const TEMPLATES: Template[] = [
  {
    id: "cafe",
    title: "Little Fern Café",
    category: "Websites",
    tag: "Restaurant",
    description: "A warm neighbourhood café site with a filterable menu.",
    prompt:
      'Build a website for Little Fern, a neighborhood cafe. Include a warm hero section with a headline, an interactive menu where visitors filter items by category (coffee, breakfast, lunch, pastries), an opening hours section, and a location section with the address and a short "find us" description. Use realistic sample content. Cozy, welcoming design that works well on mobile. No login or database.',
    art: { kind: "browser", colors: { light: ["#f5f5f3", "#e7e7e4"], dark: ["#232325", "#18181a"] } },
  },
  {
    id: "saas-landing",
    title: "SaaS landing page",
    category: "Websites",
    tag: "SaaS",
    description: "Hero, features, pricing and FAQ for a software product.",
    prompt:
      "Create a modern landing page for a project-management SaaS called Orbit. Include a sticky navbar, a bold hero with two call-to-action buttons, a features grid with icons, a three-tier pricing section with a monthly/yearly toggle, customer testimonials, an FAQ accordion and a footer. Clean, confident design with a purple-to-blue gradient accent.",
    art: { kind: "browser", colors: { light: ["#f2f3f7", "#e2e5ef"], dark: ["#20222a", "#16171d"] } },
  },
  {
    id: "portfolio",
    title: "Personal portfolio",
    category: "Websites",
    tag: "Portfolio",
    description: "Show off projects, skills and a contact form.",
    prompt:
      "Build a personal portfolio website for a product designer. Include an introduction with a short bio, a projects grid with hover effects and a detail modal, a skills section, a timeline of experience and a contact form with validation. Minimal editorial style with large typography and plenty of white space.",
    art: { kind: "browser", colors: { light: ["#f6f2f5", "#eae2e8"], dark: ["#252026", "#19161a"] } },
  },
  {
    id: "blog",
    title: "Writer’s blog",
    category: "Websites",
    tag: "Blog",
    description: "A reading-first blog with tags, search and dark mode.",
    prompt:
      "Create a blog with a home page listing posts as cards, tag filtering, a search box, individual post pages with a table of contents and estimated reading time, and an about page. Include a dark mode toggle. Use a serif font for post content and seed it with five realistic sample articles.",
    art: { kind: "browser", colors: { light: ["#f6f5f1", "#e9e6de"], dark: ["#262523", "#1a1918"] } },
  },
  {
    id: "store",
    title: "Online store",
    category: "Websites",
    tag: "Ecommerce",
    description: "Product grid, cart drawer and a checkout form.",
    prompt:
      "Build an online store for a small ceramics brand. Include a product grid with category filters and sorting, a product detail page with an image gallery and size/colour options, a slide-out shopping cart that persists in localStorage, and a checkout form (no real payment). Warm, earthy visual style.",
    art: { kind: "cards", colors: { light: ["#f3f5f4", "#e3e8e6"], dark: ["#202423", "#161918"] } },
  },
  {
    id: "habits",
    title: "Habit tracker",
    category: "Apps",
    tag: "Productivity",
    description: "Daily check-ins, streaks and a contribution-style heatmap.",
    prompt:
      "Build a habit tracker. Let me add habits with an emoji and colour, check them off each day, and see current and longest streaks. Show a GitHub-style heatmap for the last 12 weeks and a weekly summary. Save everything in localStorage. Playful, colourful design that works well on mobile.",
    art: { kind: "phone", colors: { light: ["#f4f3f7", "#e6e3ee"], dark: ["#232129", "#18161c"] } },
  },
  {
    id: "recipes",
    title: "Recipe book",
    category: "Apps",
    tag: "Lifestyle",
    description: "Search, favourite and scale your recipes.",
    prompt:
      "Create a recipe book app. Show recipes as cards with photos, cooking time and difficulty. Add search, tag filters and a favourites list. In the recipe view let me scale servings and tick off ingredients and steps while cooking. Seed it with eight sample recipes.",
    art: { kind: "phone", colors: { light: ["#f6f4f2", "#eae5e1"], dark: ["#262322", "#1a1817"] } },
  },
  {
    id: "pomodoro",
    title: "Focus timer",
    category: "Apps",
    tag: "Productivity",
    description: "A Pomodoro timer with tasks and session stats.",
    prompt:
      "Build a Pomodoro focus timer with a large circular countdown, start/pause/reset, configurable focus and break lengths, a task list where I pick the task I am working on, a chime when a session ends and a statistics view of completed sessions per day. Calm, minimal design with a dark theme.",
    art: { kind: "phone", colors: { light: ["#f3f4f5", "#e4e6e9"], dark: ["#222426", "#17191a"] } },
  },
  {
    id: "finance",
    title: "Finance dashboard",
    category: "Dashboards",
    tag: "Finance",
    description: "Spending by category, trends and budget progress.",
    prompt:
      "Build a personal finance dashboard. Include summary cards (balance, income, expenses, savings rate), a spending-by-category donut chart, a monthly trend line chart, a budget progress section with warnings and a searchable transactions table with sorting and a form to add transactions. Use realistic sample data.",
    art: { kind: "dashboard", colors: { light: ["#f1f4f6", "#e0e6ea"], dark: ["#1f2428", "#15191c"] } },
  },
  {
    id: "analytics",
    title: "SaaS analytics",
    category: "Dashboards",
    tag: "SaaS",
    description: "MRR, churn and signups with a date range picker.",
    prompt:
      "Create a SaaS metrics dashboard showing MRR, active users, churn and signups. Include a date-range selector (7d, 30d, 90d), line and bar charts that update with the range, a cohort retention table, a top-customers list and a recent-activity feed. Clean, data-dense layout with a sidebar.",
    art: { kind: "dashboard", colors: { light: ["#f4f4f6", "#e5e5ea"], dark: ["#242428", "#19191c"] } },
  },
  {
    id: "kanban",
    title: "Kanban board",
    category: "Internal tools",
    tag: "Project management",
    description: "Drag cards across columns, with labels and due dates.",
    prompt:
      "Build a Kanban board with columns (Backlog, In progress, Review, Done). Cards can be dragged between columns, edited in a modal and carry labels, an assignee avatar and a due date. Add column creation, a search/filter bar and persist the board in localStorage. Crisp, professional look.",
    art: { kind: "board", colors: { light: ["#f5f3f4", "#e8e4e6"], dark: ["#252224", "#1a1719"] } },
  },
  {
    id: "invoices",
    title: "Invoice generator",
    category: "Internal tools",
    tag: "Finance",
    description: "Create, preview and print professional invoices.",
    prompt:
      "Create an invoice generator. A form lets me enter my business details, client details and line items with quantity, price and tax. Show a live invoice preview next to the form with automatic totals, a print-friendly layout and a list of saved invoices with status (draft, sent, paid). Store data in localStorage.",
    art: { kind: "board", colors: { light: ["#f4f5f2", "#e6e8e2"], dark: ["#232421", "#181917"] } },
  },
];

export const TEMPLATE_CATEGORIES: TemplateCategory[] = ["Websites", "Apps", "Dashboards", "Internal tools"];

/** For the empty prompt box of the landing page. */
export const EXAMPLE_PROMPTS = [
  `Ask ${BRAND} to create a blog about travel…`,
  `Ask ${BRAND} to build a habit tracker with streaks…`,
  `Ask ${BRAND} to make a landing page for a coffee shop…`,
  `Ask ${BRAND} to create a personal finance dashboard…`,
  `Ask ${BRAND} to build a recipe book with search…`,
  `Ask ${BRAND} to design a portfolio for a photographer…`,
];

/** `search` must be in lower case. */
export const findTemplates = (search: string, category?: TemplateCategory): Template[] =>
  TEMPLATES.filter((one) => {
    const text = `${one.title} ${one.tag} ${one.description}`.toLowerCase();
    return text.includes(search) && (category === undefined || one.category === category);
  });
