import type { Text } from '@ap/contracts';

/** Words only a workspace reads while it confirms the equipment its panels hold. Apart from `COMPONENTS_MESSAGES`, so they load with the workspace, not with every page's start. */
export const HELD_PANEL_MESSAGES = {
  workspacePanelHeldChecking: { ko: '유지한 설비를 확인하는 중입니다.', en: 'Checking the held equipment.' },
  workspacePanelHeldUnconfirmed: { ko: '유지한 설비 가운데 지금 확인할 수 없는 것이 있어 표시하지 않습니다.', en: 'Some held equipment cannot be confirmed right now, so this panel is not shown.' },
  workspacePanelHeldCheckFailed: { ko: '유지한 설비를 확인하지 못했습니다.', en: 'Could not confirm the held equipment.' },
  workspacePanelRetryConfirm: { ko: '다시 확인', en: 'Check again' },
  workspacePanelKeepConfirmed: { ko: '확인된 설비만 유지', en: 'Keep confirmed equipment only' },
  workspacePanelSaveBlockedChecking: { ko: '유지한 설비를 확인하는 중이라 아직 저장할 수 없습니다.', en: 'Cannot save yet while checking the held equipment.' },
  workspacePanelSaveBlockedUnconfirmed: { ko: '확인할 수 없는 설비를 유지하는 패널이 있어 저장할 수 없습니다. 따라가기로 바꾸거나 패널을 닫으세요.', en: 'Cannot save while a panel holds unconfirmed equipment. Switch it to follow or close the panel.' },
  workspacePanelSaveBlockedKeepable: { ko: '확인할 수 없는 설비를 유지하는 패널이 있어 저장할 수 없습니다. 패널에서 «확인된 설비만 유지»를 누르거나, 따라가기로 바꾸거나 패널을 닫으세요.', en: 'Cannot save while a panel holds unconfirmed equipment. Choose “Keep confirmed equipment only” in the panel, switch it to follow, or close the panel.' },
  workspacePanelSaveBlockedCheckFailed: { ko: '유지한 설비를 확인하지 못해 저장할 수 없습니다. 패널에서 다시 확인하거나 따라가기로 바꾸세요.', en: 'Cannot save because the held equipment could not be confirmed. Check again in the panel, or switch it to follow.' },
  workspacePanelSaveBlockedCheckRefused: { ko: '유지한 설비를 확인하지 못해 저장할 수 없습니다. 따라가기로 바꾸거나 패널을 닫으세요.', en: 'Cannot save because the held equipment could not be confirmed. Switch it to follow or close the panel.' },
  workspacePanelSaveBlockedHidden: { ko: '지금 보이지 않는 패널이 확인할 수 없는 설비를 유지하고 있어 저장할 수 없습니다. 그 패널이 보이는 단계에서 따라가기로 바꾸거나 닫으세요.', en: 'Cannot save while a panel not shown here holds unconfirmed equipment. Go to the step that shows it, then switch it to follow or close it.' },
} satisfies Record<string, Text>;
