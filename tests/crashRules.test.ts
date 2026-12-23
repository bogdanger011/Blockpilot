// The newer plain-word crash explanations of the Mod Doctor.
import { describe, expect, it } from 'vitest'
import { diagnoseLog } from '../src/main/core/ModDoctor'

describe('known crashes', () => {
  it.each([
    ['client-only mod (Fabric)', 'net.fabricmc.loader.impl.FormattedException: Environment type SERVER is invalid for mod xaerominimap', /только для игрока: xaerominimap/],
    ['duplicate mod', "Found duplicate mods: Mod ID 'sodium' from mod files sodium-0.5.jar, sodium-0.6.jar", /дважды: sodium/],
    [
      'plugin dependency',
      "[ERROR]: Could not load 'plugins/BSkyBlock.jar' in folder 'plugins'\norg.bukkit.plugin.UnknownDependencyException: Unknown/missing dependency plugins: [BentoBox]",
      /BSkyBlock\.jar не хватает: BentoBox/
    ],
    ['plugin for newer Minecraft', "[ERROR]: Could not load 'plugins/Shiny.jar' in folder 'plugins'\norg.bukkit.plugin.InvalidPluginException: Unsupported API version 26.4", /более новой версии Minecraft \(26\.4\)/],
    ['frozen tick', 'A single server tick took 60.00 seconds (should be max 0.05)\nConsidering it to be crashed, server will forcibly shutdown.', /завис/],
    ['world locked', 'java.io.IOException: The directory is already locked', /занят другой программой/],
    ['disk full', 'java.io.IOException: No space left on device', /место на диске/],
    [
      'broken mod on Fabric',
      "[main/ERROR]: Incompatible mods found!\nnet.fabricmc.loader.impl.FormattedException: Mod discovery failed!\nCaused by: java.lang.RuntimeException: Error analyzing [C:\\Мои документы\\Сервер (1)\\mods\\битый мод.jar]: java.util.zip.ZipException: zip END header not found",
      /^Повреждён файл битый мод\.jar$/
    ],
    ['JVM flag', "Unrecognized VM option 'NoSuchFlag'\nError: Could not create the Java Virtual Machine.\nError: A fatal exception has occurred. Program will exit.", /NoSuchFlag/],
    ['too much memory', 'Error occurred during initialization of VM\nCould not reserve enough space for 943718400KB object heap', /^Компьютеру не хватило памяти/],
    ['broken jar', 'java.util.zip.ZipException: zip END header not found', /Повреждён файл/]
  ])('%s', (_name, log, title) => {
    expect(diagnoseLog(log)?.title).toMatch(title)
  })

  it('still reports memory and port problems', () => {
    expect(diagnoseLog('java.lang.OutOfMemoryError: Java heap space')?.hint).toBe('memory')
    expect(diagnoseLog('**** FAILED TO BIND TO PORT!')?.hint).toBe('port')
    // server-ip = the Radmin address while Radmin is off: the port is free, the address is what is missing
    expect(diagnoseLog('**** FAILED TO BIND TO PORT!\nThe exception was: java.net.BindException: Cannot assign requested address: bind')?.title).toMatch(/server-ip/)
  })
})
