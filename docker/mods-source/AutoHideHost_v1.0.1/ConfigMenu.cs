using System;
using StardewModdingAPI;

namespace AutoHideHost
{
    // Only the Generic Mod Config Menu API members used by this mod.
    public interface IGenericModConfigMenuApi
    {
        void Register(IManifest mod, Action reset, Action save, bool titleScreenOnly = false);
        void AddBoolOption(IManifest mod, Func<bool> getValue, Action<bool> setValue,
            Func<string> name, Func<string> tooltip = null, string fieldId = null);
    }

    internal static class ConfigMenu
    {
        public static void Register(IGenericModConfigMenuApi menu, IManifest mod,
            Func<ModConfig> config, Action save, Func<string, string> translate)
        {
            void Reset()
            {
                var current = config();
                var defaults = new ModConfig();
                current.Enabled = defaults.Enabled;
                current.AutoHideOnLoad = defaults.AutoHideOnLoad;
                current.AutoHideDaily = defaults.AutoHideDaily;
                current.InstantSleepWhenReady = defaults.InstantSleepWhenReady;
            }

            void Add(string field, Func<ModConfig, bool> get, Action<ModConfig, bool> set)
            {
                menu.AddBoolOption(mod, () => get(config()), value => set(config(), value),
                    () => translate(field + ".name"), () => translate(field + ".tooltip"), field);
            }

            menu.Register(mod, Reset, save);
            Add(nameof(ModConfig.Enabled), c => c.Enabled, (c, value) => c.Enabled = value);
            Add(nameof(ModConfig.AutoHideOnLoad), c => c.AutoHideOnLoad, (c, value) => c.AutoHideOnLoad = value);
            Add(nameof(ModConfig.AutoHideDaily), c => c.AutoHideDaily, (c, value) => c.AutoHideDaily = value);
            Add(nameof(ModConfig.InstantSleepWhenReady), c => c.InstantSleepWhenReady, (c, value) => c.InstantSleepWhenReady = value);
        }
    }
}
