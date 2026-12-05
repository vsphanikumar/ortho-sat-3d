import React, { useEffect, useState } from 'react';
import {
  Box,
  Compass,
  FileSearch,
  FlaskConical,
  HelpCircle,
  Package,
  UserCheck,
} from 'lucide-react';
import {
  ForgeConfigState,
  HumanCalibrationSession,
  StudioTab,
  loadHumanCalibrationSession,
  parseHumanCalibrationJson,
} from './types/studio';
import { TwinForgeTab } from './components/TwinForgeTab';
import { HumanTestTab } from './components/HumanTestTab';
import { FrontierModelLabTab } from './components/FrontierModelLabTab';
import { EnterpriseRlvrTab } from './components/EnterpriseRlvrTab';
import { HowItWorksModal } from './components/HowItWorksModal';

const NAV_TABS: Array<{
  id: StudioTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'FORGE', label: 'Paradox Studio', icon: Box },
  { id: 'HUMAN_TEST', label: 'Human Test', icon: UserCheck },
  { id: 'MODEL_LAB', label: 'Model Lab', icon: FlaskConical },
  { id: 'ENTERPRISE', label: 'Enterprise', icon: Package },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<StudioTab>('FORGE');
  const [showTourModal, setShowTourModal] = useState(false);
  const [auditStatus, setAuditStatus] = useState<'PASS' | 'DROP' | null>('PASS');
  const [openAuditNonce, setOpenAuditNonce] = useState(0);

  const [forgeConfig, setForgeConfig] = useState<ForgeConfigState>({
    seed: 42,
    tier: 2,
    taskFamily: 'FAMILY_A',
    projectionStandard: 'ASME_THIRD_ANGLE',
    domainSkin: 'MECHANICAL_CAD',
    renderTier: 'CLEAN_CAD_LIGHT',
  });
  const [compileNonce, setCompileNonce] = useState(0);
  const [humanResetNonce] = useState(0);

  const [humanSession, setHumanSession] = useState<HumanCalibrationSession | null>(() =>
    loadHumanCalibrationSession()
  );

  // Optional Cloud Run cold-start support: auto-load committed public/data/human_calibration.json if non-empty
  useEffect(() => {
    if (humanSession) return;
    let active = true;
    fetch('/data/human_calibration.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (!active || !text || !text.trim()) return;
        const parsed = parseHumanCalibrationJson(text);
        if (parsed) setHumanSession(parsed);
      })
      .catch(() => {
        // Optional file absent — remain clean empty state
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectTab = (tab: StudioTab) => {
    setActiveTab(tab);
  };

  const handleInspect3DProofFromLab = (nextConfig: ForgeConfigState) => {
    setForgeConfig(nextConfig);
    handleSelectTab('FORGE');
    setCompileNonce((n) => n + 1);
  };

  const handleOpenProofAudit = () => {
    if (activeTab !== 'FORGE') {
      setActiveTab('FORGE');
    }
    setOpenAuditNonce((n) => n + 1);
  };

  return (
    <div className="min-h-screen bg-[#090D12] text-slate-100 flex flex-col">
      {/* Unified Responsive 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-[#090D12]/95 border-b border-[#1E293B] px-3 md:px-5 lg:px-8">
        <div className="max-w-[1480px] mx-auto min-h-14 flex flex-wrap md:flex-nowrap items-center justify-between gap-x-4 lg:gap-x-8 gap-y-2 py-2 md:py-0">
          {/* Zone 1: Crisp Brand Wordmark */}
          <button
            type="button"
            onClick={() => handleSelectTab('FORGE')}
            className="inline-flex items-center gap-2 font-display font-bold text-[15px] tracking-tight text-slate-50 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#06B6D4] rounded"
          >
            <Compass className="w-4 h-4 text-[#06B6D4] shrink-0" />
            <span>ORTHO-SAT</span>
          </button>

          {/* Zone 2: Clean Icon + Label Navigation Tabs */}
          <nav
            role="tablist"
            aria-label="Workspace Navigation"
            className="flex items-center gap-1 sm:gap-2 lg:gap-5 order-3 md:order-2 w-full md:w-auto justify-between md:justify-center overflow-x-auto no-scrollbar border-t border-[#1E293B] md:border-t-0 pt-1.5 md:pt-0 md:h-14"
          >
            {NAV_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  type="button"
                  onClick={() => handleSelectTab(tab.id)}
                  className={`relative h-10 md:h-14 inline-flex items-center gap-1.5 px-2 lg:px-2.5 text-xs lg:text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:text-white ${
                    isActive ? 'text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isActive ? 'text-[#06B6D4]' : 'text-slate-400'
                    }`}
                  />
                  <span>{tab.label}</span>
                  {tab.id === 'HUMAN_TEST' && humanSession && (
                    <span className="font-mono text-[11px] text-[#10B981] tabular-nums">
                      {humanSession.accuracyPct}%
                    </span>
                  )}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-1 right-1 h-[2px] bg-[#06B6D4] rounded-full"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 30s Tour + Compact Proof & Audit Status */}
          <div className="flex items-center gap-2 shrink-0 order-2 md:order-3">
            <button
              type="button"
              onClick={() => setShowTourModal(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#111926] hover:bg-[#192436] border border-[#263348] text-slate-100 font-medium text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#06B6D4]"
            >
              <HelpCircle className="w-3.5 h-3.5 text-[#06B6D4] shrink-0" />
              <span>30s Tour</span>
            </button>

            <button
              type="button"
              onClick={handleOpenProofAudit}
              title="Open Formal Proof & Pixel Audit inspector"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0D1520] hover:bg-[#162232] border border-[#263348] text-xs font-medium text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#10B981]"
            >
              <FileSearch
                className={`w-3.5 h-3.5 shrink-0 ${
                  auditStatus === 'DROP' ? 'text-[#EF4444]' : 'text-[#34D399]'
                }`}
              />
              <span className="hidden sm:inline">Proof &amp; Audit</span>
              {auditStatus && (
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    auditStatus === 'PASS' ? 'text-[#34D399]' : 'text-[#FCA5A5]'
                  }`}
                >
                  · {auditStatus}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Active Workspace */}
      <main className="flex-1 min-h-0">
        {activeTab === 'FORGE' && (
          <TwinForgeTab
            config={forgeConfig}
            onConfigChange={setForgeConfig}
            compileTriggerNonce={compileNonce}
            openAuditNonce={openAuditNonce}
            onAuditStatusChange={setAuditStatus}
            onStartHumanTest={() => handleSelectTab('HUMAN_TEST')}
            onOpenModelLab={() => handleSelectTab('MODEL_LAB')}
          />
        )}

        {activeTab === 'HUMAN_TEST' && (
          <HumanTestTab
            existingSession={humanSession}
            onSessionComplete={(session) => setHumanSession(session)}
            onOpenModelLab={() => handleSelectTab('MODEL_LAB')}
            resetTriggerNonce={humanResetNonce}
          />
        )}

        {activeTab === 'MODEL_LAB' && (
          <FrontierModelLabTab
            humanSession={humanSession}
            onLaunchHumanTest={() => handleSelectTab('HUMAN_TEST')}
            onInspect3DProof={handleInspect3DProofFromLab}
          />
        )}

        {activeTab === 'ENTERPRISE' && (
          <EnterpriseRlvrTab onOpenModelLab={() => handleSelectTab('MODEL_LAB')} />
        )}
      </main>

      {/* 3-Step Visual "How It Works (30s Tour)" Modal */}
      <HowItWorksModal
        open={showTourModal}
        onClose={() => setShowTourModal(false)}
        onJumpToTab={handleSelectTab}
      />
    </div>
  );
}
