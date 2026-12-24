import { usePlatform } from '@ap/kernel';
import { PanelRecipeBack } from '@ap/components';
import { manifests } from '../../index';
import { panelRecipe } from './recipeModel';

/** The back of a panel: the SDK recipe of its declaration, with the source of HW Time. */
export default function RecipeBackFor({ id, context, primary, canPin, onClose }: { id: string; context: Readonly<Record<string, unknown>>; primary: boolean; canPin: boolean; onClose: () => void }) {
  const { registry } = usePlatform();
  const [menu] = manifests;
  const recipe = menu && panelRecipe(registry.panels(menu.id).find(panel => panel.id === id), context, { primary, canPin });
  return recipe ? <PanelRecipeBack recipe={recipe} onClose={onClose} /> : null;
}
