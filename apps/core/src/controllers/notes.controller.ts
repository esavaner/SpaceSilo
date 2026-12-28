import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { FindNotesRequest, CreateNoteRequest, type TokenPayload, UpdateNoteRequest } from '@repo/shared/server';
import { NotesService } from '@/services/notes.service';
import { User } from '@/decorators/user.decorator';

@Controller('notes')
export class NotesController {
  constructor(private readonly notesService: NotesService) {}

  @Post()
  create(@Body() dto: CreateNoteRequest, @User() user: TokenPayload) {
    return this.notesService.create(dto, user);
  }

  @Get()
  findAll(@Query() query: FindNotesRequest, @User() user: TokenPayload) {
    return this.notesService.findAll(user, query);
  }

  @Get('storage')
  storage(@User() user: TokenPayload) {
    return this.notesService.storage(user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @User() user: TokenPayload) {
    return this.notesService.findOne(id, user);
  }

  @Get(':id/trash')
  findTrashed(@Param('id') id: string, @User() user: TokenPayload) {
    return this.notesService.findOne(id, user, 'read', 'trash');
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateNoteRequest, @User() user: TokenPayload) {
    return this.notesService.update(id, dto, user);
  }

  @Delete(':id')
  remove(@Param('id') id: string, @User() user: TokenPayload) {
    return this.notesService.remove(id, user);
  }
}
