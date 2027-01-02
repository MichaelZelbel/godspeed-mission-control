import { lazy, Suspense, useEffect } from 'react';
import { onThisComputer } from '@/lib/on-this-computer';
import { BrowserRouter, Routes, Route, Navigate, Link, Outlet, useLocation } from 'react-router-dom';
import { BRAIN_PAGE } from '@/lib/brain-page';
import { ThemeProvider } from 'next-themes';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Toaster } from '@/components/ui/toaster';
import { Toaster as Sonner } from '@/components/ui/sonner';
import { RouteErrorBoundary } from '@/components/ErrorBoundary';
import {GlobalAIChatFAB} from '@/components/chat/GlobalAIChatFAB';
import { AuthScreen, AuthShell } from '@/components/auth/AuthScreen';

import {DashboardLayout} from '@/components/layout/DashboardLayout';
// Note text the notebook has not confirmed yet, sent again from the moment the page opens (#29).
import {AddonDraftsProvider} from '@/components/addons/AddonDrafts';
import {KeepUnsavedNotes} from '@/hooks/useUnsavedNotes';
const Notes=lazy(()=>import('./pages/Notes')),People=lazy(()=>import('./pages/People')),World=lazy(()=>import('./pages/World'));
const Profile=lazy(()=>import('./pages/Profile')),Collections=lazy(()=>import('./pages/Collections')),CollectionDetail=lazy(()=>import('./pages/CollectionDetail'));
const CollectionSchema=lazy(()=>import('./pages/CollectionSchema')),CollectionTemplates=lazy(()=>import('./pages/CollectionTemplates'));
// A habit on the Trackers shelf (D-321, step 3).
const HabitTracker=lazy(()=>import('./pages/HabitTracker'));
const Timeline=lazy(()=>import('./pages/TimelinePage')),Media=lazy(()=>import('./pages/MediaLibrary')),Review=lazy(()=>import('./pages/ReviewQueue'));
const Groups=lazy(()=>import('./pages/Groups')),GroupDetail=lazy(()=>import('./pages/GroupDetail')),Actions=lazy(()=>import('./pages/Actions'));
const Activity=lazy(()=>import('./pages/ActivityPage')),WeeklyReview=lazy(()=>import('./pages/WeeklyReview'));
const KnowledgeGraph=lazy(()=>import('./pages/KnowledgeGraph'));
// Godspeed's brain (lib/brain-page.ts): who it is, its rules, what it knows about you, its skills.
const Identity=lazy(()=>import('./pages/Identity'));
const AddonPage=lazy(()=>import('./pages/AddonPage'));
// Its address until 16 October 2026 ("Identity"), with a section after # kept.
function ToBrainPage(){const {search,hash}=useLocation();return <Navigate to={BRAIN_PAGE.path+search+hash} replace/>;}
const Control=lazy(()=>import('./local/Control'));
// Each goal with its weekly number, decisions, work and research (local/Goals.tsx, 18 October 2026).
const Goals=lazy(()=>import('./local/Goals'));
const ImportMenerio=lazy(()=>import('./local/ImportMenerio'));
// The chats Godspeed saved, and forgetting one (2.0.14).
const PastChats=lazy(()=>import('./pages/PastChats'));
const ConnectTelegram=lazy(()=>import('./local/ConnectTelegram'));
const Home=lazy(()=>import('./local/Home'));
const SharedNote=lazy(()=>import('./pages/SharedNote'));
// The pages that live under /dashboard also open from their short address (#736): /timeline goes to
// /dashboard/timeline, with any further path, query and # section kept.
export const SHORT_ADDRESSES=['notes','graph','people','world','groups','timeline','media','review','review-queue','activity','actions','goals','profile','brain','identity','settings','chat','telegram','past-chats'] as const;
function Unavailable(){return <div role="alert"><p>This page is unavailable.</p><p><Link to="/dashboard" className="text-primary underline underline-offset-4">Go to the Dashboard</Link></p></div>;}
function ShortAddress(){
  const {pathname,search,hash}=useLocation();
  const [,name,...rest]=pathname.split('/');
  if(!(SHORT_ADDRESSES as readonly string[]).includes(name))return <Unavailable/>;
  return <Navigate to={['/dashboard',name,...rest].join('/')+search+hash} replace/>;
}
function Reconnect({error,refreshSession}:{error:string;refreshSession:()=>Promise<void>}){
  return <AuthShell><h2>Let’s reconnect</h2><p className="auth-intro" role="alert">{error}</p><button className="auth-primary" onClick={refreshSession}>Try again</button></AuthShell>;
}
function Layout(){
  const {user,loading,authError,refreshSession,local}=useAuth();
  if(loading)return <AuthShell><h2>Opening Godspeed Mission Control</h2><p role="status">Checking your sign-in…</p></AuthShell>;
  if(!user&&authError)return <Reconnect error={authError} refreshSession={refreshSession}/>;
  // A notebook on this computer needs no sign-in (the server always answers signed in there), so it
  // never lands on the server's sign-in, invite or setup screens, even if a read comes back oddly.
  if(!user&&local)return <AuthShell><h2>Reconnecting to your notebook</h2><p className="auth-intro" role="status">Your notebook is on this computer and needs no sign-in.</p><button className="auth-primary" onClick={refreshSession}>Try again</button></AuthShell>;
  if(!user)return <AuthScreen/>;
  return <><KeepUnsavedNotes/><AddonDraftsProvider key={user.id}><DashboardLayout/></AddonDraftsProvider></>;
}
// A setup link only means something on a server install. A local notebook's server always answers
// signed in, so its stale setup link goes back to the dashboard; a read that fails cannot say
// whether the server is local, so the reconnect shell keeps the server's screens away until it answers.
function SetupRoute(){
  const {user,local,authError,refreshSession}=useAuth();
  if(local)return <Navigate to="/dashboard" replace/>;
  if(!user&&authError&&onThisComputer())return <Reconnect error={authError} refreshSession={refreshSession}/>;
  return <AuthScreen/>;
}
// An add-on's own page (/addons/<id>/) is served by the server and is no part of this app. The sign-in
// and every link in the app change the address without asking the server, so this screen asks it. A
// reload, because the address is already right and going to the same address with a # part loads nothing.
export const serverPage={load:()=>window.location.reload()};
function ServerPage(){
  useEffect(()=>{serverPage.load();},[]);
  return <AuthShell><h2>Opening the page</h2><p role="status">One moment…</p></AuthShell>;
}
// The notebook's addresses; App puts them in the browser's router, the tests in a memory router.
export function AppRoutes(){return <Routes><Route path="/setup" element={<SetupRoute/>}/><Route path="/addons/*" element={<ServerPage/>}/><Route path="/shared/:token" element={<Suspense fallback={<p>Opening...</p>}><SharedNote/></Suspense>}/><Route element={<Layout/>}>
  <Route path="/" element={<Navigate to="/dashboard" replace/>}/><Route path="/dashboard" element={<Home/>}/>
  <Route path="/dashboard/chat" element={<GlobalAIChatFAB page/>}/><Route path="/dashboard/control" element={<Navigate to="/dashboard" replace/>}/><Route path="/dashboard/notes/*" element={<Notes/>}/>
  <Route path="/dashboard/goals" element={<Goals/>}/>
  <Route path="/dashboard/settings" element={<Control/>}/><Route path="/settings" element={<Control/>}/>
  <Route path="/dashboard/settings/import" element={<ImportMenerio/>}/>
  <Route path="/dashboard/past-chats" element={<PastChats/>}/>
  <Route path="/dashboard/telegram" element={<ConnectTelegram/>}/>
  <Route path="/dashboard/people" element={<People/>}/><Route path="/dashboard/people/:id" element={<People/>}/>
  <Route path="/dashboard/world" element={<World/>}/><Route path="/dashboard/world/:id" element={<World/>}/>
  <Route path="/dashboard/profile" element={<Profile/>}/><Route path={BRAIN_PAGE.path} element={<Identity/>}/><Route path={BRAIN_PAGE.oldPath} element={<ToBrainPage/>}/><Route path="/dashboard/timeline" element={<Timeline/>}/>
  <Route path="/dashboard/media" element={<Media/>}/><Route path="/dashboard/review-queue" element={<Review/>}/>
  <Route path="/dashboard/groups" element={<Groups/>}/><Route path="/dashboard/groups/:slug" element={<GroupDetail/>}/>
  <Route path="/dashboard/actions" element={<Actions/>}/><Route path="/dashboard/activity" element={<Activity/>}/><Route path="/dashboard/review" element={<WeeklyReview/>}/>
  <Route path="/collections" element={<Collections/>}/><Route path="/collections/templates" element={<CollectionTemplates/>}/>
  <Route path="/collections/:slug/schema" element={<CollectionSchema/>}/><Route path="/collections/:slug/:itemId" element={<CollectionDetail/>}/><Route path="/collections/:slug" element={<CollectionDetail/>}/><Route path="/trackers/habits/:id" element={<HabitTracker/>}/>
  <Route path="/dashboard/graph" element={<KnowledgeGraph/>}/>
  <Route path="/dashboard/addons/:id/:page?" element={<AddonPage/>}/><Route path="/:name/*" element={<ShortAddress/>}/><Route path="*" element={<Unavailable/>}/>
</Route></Routes>;}
export default function App(){return <ThemeProvider attribute="class" defaultTheme="dark"><TooltipProvider><Toaster/><Sonner/><BrowserRouter><AuthProvider><AppRoutes/></AuthProvider></BrowserRouter></TooltipProvider></ThemeProvider>;}
