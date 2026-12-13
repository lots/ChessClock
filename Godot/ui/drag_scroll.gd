class_name DragScroll
extends RefCounted
## drag_scroll.gd — 「按住拖动」来滚动（手机手指 / 电脑鼠标都行）
##
## 网页版天生就能拖：滚动是浏览器管的。Godot 的 ScrollContainer 只认滚轮和滚动条，
## 手指划过去它不理你 —— 这就是设置页在手机上「必须拖滚动条才能往下」的原因。
## 这里补一层手势：
##
##   · 按下：记住起点与当前滚动位置
##   · 移动：超过 8px 就判定为「拖动」，按位移改 scroll_vertical（带小数累积，不会丢小位移）
##   · 抬起：如果这次是拖动，返回 true —— 调用方用 set_input_as_handled() 吞掉它，
##           否则「拖完手一松」会正好点中松手处的按钮（误触）
##
## 用法：`DragScroll.new(scroll_container)`，然后把它喂给每个 InputEvent（见 main.gd::_input）。

## 超过这个位移（像素）才算拖动，避免手抖把点击吃掉
const THRESHOLD := 8.0

var _scroll: ScrollContainer
var _pressed := false
var _moved := false
var _start_y := 0.0
var _last_y := 0.0
var _target := 0.0


func _init(scroll: ScrollContainer) -> void:
	_scroll = scroll


## 这次手势是不是拖动（测试与调试用）
func is_dragging() -> bool:
	return _moved


## 绑在哪个滚动区上（main 用它判断要不要重新建一个手势器）
func container() -> ScrollContainer:
	return _scroll


## 喂一个输入事件，返回 true 表示「这是一次拖动后的抬起，请吞掉它」
func feed(event: InputEvent) -> bool:
	if _scroll == null or not is_instance_valid(_scroll) or not _scroll.is_visible_in_tree():
		return false
	if event is InputEventScreenTouch:
		return _on_press(event.position, event.pressed)
	if event is InputEventScreenDrag:
		_on_move(event.position)
		return false
	if event is InputEventMouseButton and event.button_index == MOUSE_BUTTON_LEFT:
		return _on_press(event.position, event.pressed)
	if event is InputEventMouseMotion and (event.button_mask & MOUSE_BUTTON_MASK_LEFT) != 0:
		_on_move(event.position)
		return false
	return false


func _on_press(pos: Vector2, pressed: bool) -> bool:
	if pressed:
		_pressed = true
		_moved = false
		_start_y = pos.y
		_last_y = pos.y
		_target = float(_scroll.scroll_vertical)
		return false
	# 抬起
	_pressed = false
	var was_drag := _moved
	_moved = false
	return was_drag


func _on_move(pos: Vector2) -> void:
	if not _pressed:
		return
	var dy := pos.y - _last_y
	_last_y = pos.y
	if absf(pos.y - _start_y) > THRESHOLD:
		_moved = true
	if not _moved:
		return
	_target -= dy
	var max_scroll := maxf(0.0, _scroll.get_v_scroll_bar().max_value - _scroll.size.y)
	_target = clampf(_target, 0.0, max_scroll)
	_scroll.scroll_vertical = int(roundf(_target))
