import { FeatureDetailDrawer, FeatureScreenPage, departmentRulesRoute, useDepartmentRulesHere, useDepartmentRulesSearch } from '@ap/feature-bridge';
import { DepartmentRulesScreen, isDepartmentRulesSearchValueValid } from '@ap/feature-screens/operator-screens/department-rules';

export default function FeatureDepartmentRules() {
  return (
    <FeatureScreenPage route={departmentRulesRoute} isValid={isDepartmentRulesSearchValueValid}
      useSearch={useDepartmentRulesSearch} useHere={useDepartmentRulesHere}>
      <DepartmentRulesScreen renderDetail={parts => <FeatureDetailDrawer parts={parts} onClose={parts.requestClose} insetBodyTop />} />
    </FeatureScreenPage>
  );
}
