Pod::Spec.new do |s|
  s.name = 'SpaceSiloCameraRoll'
  s.version = '1.0.0'
  s.summary = 'SpaceSilo Camera Roll access'
  s.homepage = 'https://github.com/esavaner/SpaceSilo'
  s.license = { :type => 'MIT' }
  s.author = 'SpaceSilo'
  s.source = { :git => 'https://github.com/esavaner/SpaceSilo.git' }
  s.platform = :ios, '16.4'
  s.static_framework = true
  s.source_files = '*.swift'
  s.framework = 'Photos'
  s.dependency 'ExpoModulesCore'
end
